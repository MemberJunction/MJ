import {
    BaseLLM,
    ChatMessage,
    ChatMessageContentBlock,
    ChatMessageRole,
    ChatParams,
    ChatResult,
    ChatResultChoice,
    ClassifyParams,
    ClassifyResult,
    ModelUsage,
    SummarizeParams,
    SummarizeResult,
} from '@memberjunction/ai';
import { CliProcessPool } from './CliProcessPool.js';
import { ClassifyCliFailure, CliHarnessError } from './errors.js';
import { NodeCliProcessRunner } from './NodeCliProcessRunner.js';
import type {
    CliHarnessConfig,
    CliInvocationSpec,
    CliParsedResponse,
    CliProcessResult,
    CliProcessRunner,
    CliStreamChunkResult,
    FormattedCliPrompt,
    WarmPoolConfig,
    WarmWorkerHandle,
    WarmWorkerKey,
    WarmWorkerLease,
} from './types.js';

interface StreamUsageAccumulator {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
}

/**
 * Abstract base class for MemberJunction LLM drivers backed by local subscription CLIs
 * (Antigravity CLI, Claude Code CLI, Codex CLI, Grok Build CLI).
 *
 * Centralizes:
 * - Keyless & explicit-opt-in capability flags (`RequiresAPIKey = false`, `RequiresExplicitVendorOptIn = true`)
 * - Optional JSON configuration parsing & per-slot environment isolation
 * - Prompt/message formatting and large-prompt stdin handoff limits
 * - Exclusive warm worker pooling (only when subclass sets `SupportsWarmPooling = true`)
 * - One-shot non-streaming execution, streaming NDJSON iteration, cancellation, and structured failover error classification
 */
export abstract class BaseHarnessLLM extends BaseLLM {
    /** Default CLI subprocess timeout (5 minutes) when `TimeoutMs` is not configured. */
    public static readonly DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5-minute default CLI subprocess timeout for local LLM inference
    /** Largest prompt byte length passed inline on argv before switching to stdin delivery. */
    public static readonly INLINE_PROMPT_ARG_MAX_BYTES = 64 * 1024; // 64 KiB cap stays below Linux MAX_ARG_STRLEN (128 KiB) and macOS ARG_MAX to prevent spawn E2BIG

    /** Local CLI subscription drivers do not require cloud API keys. */
    public static override readonly RequiresAPIKey: boolean = false;
    /** Local CLI drivers require explicit opt-in via AI Configuration `VendorPreferenceOrder`, explicit `vendorId`, or env opt-in. */
    public static override readonly RequiresExplicitVendorOptIn: boolean = true;

    private readonly processRunner: CliProcessRunner;
    private readonly processPool: CliProcessPool;
    private readonly apiKeyConfig: CliHarnessConfig;
    private streamingModel: string | undefined = undefined;
    private streamingThinking: string = '';
    private streamingFinalContent: string | undefined = undefined;

    /** Whether this CLI driver supports pooling persistent warm workers across sequential turns. */
    public abstract get SupportsWarmPooling(): boolean;
    /** Canonical MJ AI Vendor name (e.g., `'Antigravity CLI'`). */
    public abstract get VendorKey(): string;
    /** Default executable name resolved on PATH when `BinaryPath` is not configured. */
    protected abstract get DefaultBinaryName(): string;

    /** Builds the process launch specification for a one-shot or streaming CLI invocation. */
    protected abstract BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        streaming: boolean
    ): CliInvocationSpec;

    /** Parses the stdout of a non-streaming one-shot invocation into a normalized response. */
    protected abstract ParseJsonOutput(
        stdout: string,
        stderr: string,
        requestedModel: string
    ): CliParsedResponse;

    /** Parses a single stdout NDJSON line emitted during streaming into a chunk result. */
    protected abstract ParseStreamLine(line: string): CliStreamChunkResult | null;

    /** Cloud API key env vars stripped when `StripConflictingApiKeys !== false`. */
    protected get ConflictingApiKeyEnvVars(): string[] {
        return [];
    }

    /** CLI harness drivers support streaming via NDJSON stdout parsing. */
    public override get SupportsStreaming(): boolean {
        return true;
    }

    constructor(
        apiKey: string = '',
        processRunner?: CliProcessRunner,
        processPool?: CliProcessPool
    ) {
        super(apiKey);
        this.processRunner = processRunner ?? new NodeCliProcessRunner();
        this.processPool = processPool ?? CliProcessPool.Instance;
        this.apiKeyConfig = this.parseApiKeyConfig(apiKey);
    }

    /**
     * Spawns a new persistent warm worker for subclasses where `SupportsWarmPooling === true`.
     * Subclasses that support warm pooling MUST override this method.
     */
    protected CreateWarmWorker(_key: WarmWorkerKey, _params: ChatParams): Promise<WarmWorkerHandle> {
        return Promise.reject(
            new CliHarnessError(
                this.VendorKey,
                'protocol_error',
                `${this.VendorKey} does not implement warm worker creation`,
                {
                    errorType: 'ServiceUnavailable',
                    severity: 'Retriable',
                    canFailover: true,
                    providerErrorCode: 'cli_warm_pool_unsupported',
                    context: { provider: this.VendorKey, reason: 'protocol_error' },
                }
            )
        );
    }

    /** @inheritdoc */
    protected override async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const startTime = new Date();
        if (this.SupportsWarmPooling && this.IsWarmPoolEnabled()) {
            return this.executeWithWarmPool(params, startTime);
        }
        return this.executeOneShotNonStreaming(params, startTime);
    }

    /** @inheritdoc */
    protected override async createStreamingRequest(
        params: ChatParams
    ): Promise<AsyncIterable<CliStreamChunkResult>> {
        const formatted = this.FormatMessagesAsPrompt(params.messages, params.assistantPrefill);
        const spec = this.BuildOneShotInvocation(params, formatted, true);
        this.streamingModel = params.model;
        return this.createStreamIterable(spec, params.cancellationToken);
    }

    /** @inheritdoc */
    protected override processStreamingChunk(chunk: CliStreamChunkResult): {
        content: string;
        finishReason?: string;
        usage?: StreamUsageAccumulator;
    } {
        if (chunk.Model) {
            this.streamingModel = chunk.Model;
        }
        if (chunk.ThinkingDelta) {
            this.streamingThinking += chunk.ThinkingDelta;
        }
        if (chunk.FinalContent !== undefined && chunk.FinalContent.length > 0) {
            this.streamingFinalContent = chunk.FinalContent;
        }
        const usage = this.buildChunkUsage(chunk);
        return {
            content: chunk.TextDelta ?? '',
            finishReason: chunk.IsFinal ? 'stop' : undefined,
            usage,
        };
    }

    /** @inheritdoc */
    protected override finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: CliStreamChunkResult | null | undefined,
        usage: StreamUsageAccumulator | null | undefined
    ): ChatResult {
        const now = new Date();
        const result = new ChatResult(true, now, now);
        const content =
            accumulatedContent && accumulatedContent.length > 0
                ? accumulatedContent
                : (this.streamingFinalContent ?? '');
        const thinking = this.streamingThinking.trim() || undefined;
        const promptTokens = usage?.promptTokens ?? lastChunk?.PromptTokens ?? 0;
        const completionTokens = usage?.completionTokens ?? lastChunk?.CompletionTokens ?? 0;

        result.statusText = 'OK';
        result.errorMessage = '';
        result.exception = null;
        result.data = {
            model: this.streamingModel ?? lastChunk?.Model,
            choices: [this.buildAssistantChoice(content, thinking)],
            usage: new ModelUsage(promptTokens, completionTokens),
        };
        result.modelSpecificResponseDetails = {
            provider: this.VendorKey,
            model: result.data.model,
            streaming: true,
        };
        return result;
    }

    /** @inheritdoc */
    protected override resetStreamingState(): void {
        super.resetStreamingState();
        this.streamingModel = undefined;
        this.streamingThinking = '';
        this.streamingFinalContent = undefined;
    }

    /** @inheritdoc */
    public override async SummarizeText(_params: SummarizeParams): Promise<SummarizeResult> {
        throw new Error('Method not implemented. Use ChatCompletion with a summarization prompt instead.');
    }

    /** @inheritdoc */
    public override async ClassifyText(_params: ClassifyParams): Promise<ClassifyResult> {
        throw new Error('Method not implemented. Use ChatCompletion with a classification prompt instead.');
    }

    /** Resolves merged configuration from constructor JSON `apiKey` and `AdditionalSettings`. */
    protected ResolveConfig(): CliHarnessConfig {
        const extra = this.extractConfigFromSettings(this.AdditionalSettings);
        return {
            ...this.apiKeyConfig,
            ...extra,
            EnvOverrides: {
                ...(this.apiKeyConfig.EnvOverrides ?? {}),
                ...(extra.EnvOverrides ?? {}),
            },
        };
    }

    /** Returns the executable binary path configured for this driver. */
    protected ResolveBinaryPath(): string {
        return this.ResolveConfig().BinaryPath?.trim() || this.DefaultBinaryName;
    }

    /** Returns the subprocess timeout in milliseconds. */
    protected ResolveTimeoutMs(): number {
        const configured = this.ResolveConfig().TimeoutMs;
        return configured !== undefined && configured > 0
            ? configured
            : BaseHarnessLLM.DEFAULT_TIMEOUT_MS;
    }

    /** Returns the account slot key isolating warm pool workers across distinct local logins. */
    protected ResolveAccountSlotKey(): string {
        const cfg = this.ResolveConfig();
        if (cfg.AccountSlotKey?.trim()) {
            return cfg.AccountSlotKey.trim();
        }
        const parts: string[] = [];
        if (cfg.HomeDir?.trim()) parts.push(`home=${cfg.HomeDir.trim()}`);
        if (cfg.XdgConfigHome?.trim()) parts.push(`xdg=${cfg.XdgConfigHome.trim()}`);
        if (cfg.ClaudeConfigDir?.trim()) parts.push(`claude=${cfg.ClaudeConfigDir.trim()}`);
        if (cfg.CodexHome?.trim()) parts.push(`codex=${cfg.CodexHome.trim()}`);
        if (cfg.BinaryPath?.trim()) parts.push(`bin=${cfg.BinaryPath.trim()}`);
        if (cfg.WorkingDirectory?.trim()) parts.push(`cwd=${cfg.WorkingDirectory.trim()}`);
        return parts.length > 0 ? parts.join('|') : 'default';
    }

    /** Returns true when warm pooling is enabled by config (defaults to true). */
    protected IsWarmPoolEnabled(): boolean {
        return this.ResolveConfig().WarmPoolEnabled !== false;
    }

    /** Resolves warm pool TTL and turn recycling settings. */
    protected ResolveWarmPoolConfig(): WarmPoolConfig {
        const cfg = this.ResolveConfig();
        return {
            IdleTtlMs: cfg.IdleTtlMs ?? CliProcessPool.DEFAULT_IDLE_TTL_MS,
            MaxTurnsPerWorker: cfg.MaxTurnsPerWorker ?? CliProcessPool.DEFAULT_MAX_TURNS_PER_WORKER,
        };
    }

    /** Normalizes effort strings into a canonical pool bucket key. */
    protected NormalizeEffortKey(effortLevel?: string): string {
        return effortLevel?.trim().toLowerCase() || 'default';
    }

    /** Returns true when `text` exceeds the safe inline argv byte threshold. */
    protected ExceedsInlineArgLimit(text: string): boolean {
        return Buffer.byteLength(text, 'utf8') > BaseHarnessLLM.INLINE_PROMPT_ARG_MAX_BYTES;
    }

    /**
     * Builds an isolated child process environment: copies `process.env`, removes conflicting
     * cloud API keys when `StripConflictingApiKeys !== false`, and applies per-slot directory
     * and custom env overrides.
     */
    protected BuildProcessEnvironment(): Record<string, string> {
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
            if (value !== undefined) {
                env[key] = value;
            }
        }

        const cfg = this.ResolveConfig();
        if (cfg.StripConflictingApiKeys !== false) {
            for (const apiKeyVar of this.ConflictingApiKeyEnvVars) {
                delete env[apiKeyVar];
            }
        }
        if (cfg.HomeDir) {
            env['HOME'] = cfg.HomeDir;
            delete env['XDG_CONFIG_HOME'];
            delete env['CLAUDE_CONFIG_DIR'];
            delete env['CODEX_HOME'];
        }
        if (cfg.XdgConfigHome) {
            env['XDG_CONFIG_HOME'] = cfg.XdgConfigHome;
        }
        if (cfg.ClaudeConfigDir) {
            env['CLAUDE_CONFIG_DIR'] = cfg.ClaudeConfigDir;
        }
        if (cfg.CodexHome) {
            env['CODEX_HOME'] = cfg.CodexHome;
        }
        if (cfg.EnvOverrides) {
            for (const [key, value] of Object.entries(cfg.EnvOverrides)) {
                env[key] = value;
            }
        }
        return env;
    }

    /**
     * Formats MJ {@link ChatMessage} inputs into separated system and user prompts, plus a
     * combined prompt envelope for CLIs that lack a dedicated system-prompt flag.
     */
    protected FormatMessagesAsPrompt(
        messages: ChatMessage[],
        assistantPrefill?: string
    ): FormattedCliPrompt {
        const systemParts: string[] = [];
        const conversationTurns: Array<{ Role: ChatMessageRole; Text: string }> = [];

        for (const message of messages) {
            const text = this.extractMessageText(message);
            if (!text) {
                continue;
            }
            if (message.role === ChatMessageRole.system) {
                systemParts.push(text);
            } else {
                conversationTurns.push({ Role: message.role, Text: text });
            }
        }

        const systemPrompt = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;
        const userPrompt = this.formatConversationTurns(conversationTurns, assistantPrefill);
        const combinedPrompt = systemPrompt
            ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${userPrompt}`
            : userPrompt;

        return {
            SystemPrompt: systemPrompt,
            UserPrompt: userPrompt,
            CombinedPrompt: combinedPrompt,
        };
    }

    private async executeWithWarmPool(params: ChatParams, startTime: Date): Promise<ChatResult> {
        const formatted = this.FormatMessagesAsPrompt(params.messages, params.assistantPrefill);
        const key: WarmWorkerKey = {
            VendorKey: this.VendorKey,
            AccountSlotKey: this.ResolveAccountSlotKey(),
            Model: params.model,
            Effort: this.NormalizeEffortKey(params.effortLevel),
        };

        let lease: WarmWorkerLease;
        try {
            lease = await this.processPool.Acquire(
                key,
                () => this.CreateWarmWorker(key, params),
                this.ResolveWarmPoolConfig()
            );
        } catch (acquireError) {
            if (this.IsCancellationError(acquireError, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, {
                    error: acquireError,
                    signal: params.cancellationToken,
                });
            }
            // Warm worker startup failed before any turn ran — fall back cleanly to one-shot subprocess.
            return this.executeOneShotNonStreaming(params, startTime);
        }

        let healthy = false;
        try {
            const parsed = await lease.Worker.ExecuteTurn(
                formatted.UserPrompt,
                formatted.SystemPrompt,
                params.cancellationToken
            );
            healthy = true;
            return this.buildSuccessChatResult(startTime, parsed, params.model, true);
        } catch (turnError) {
            if (this.IsCancellationError(turnError, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, {
                    error: turnError,
                    signal: params.cancellationToken,
                });
            }
            const normalizedError =
                turnError instanceof CliHarnessError
                    ? turnError
                    : ClassifyCliFailure(this.VendorKey, null, this.describeUnknownError(turnError), '');
            return this.BuildErrorChatResult(startTime, normalizedError, 'Error', this.VendorKey);
        } finally {
            await this.processPool.Release(lease, healthy);
        }
    }

    private async executeOneShotNonStreaming(params: ChatParams, startTime: Date): Promise<ChatResult> {
        const formatted = this.FormatMessagesAsPrompt(params.messages, params.assistantPrefill);
        const spec = this.BuildOneShotInvocation(params, formatted, false);

        let procResult: CliProcessResult;
        try {
            procResult = await this.processRunner.RunOneShot(spec, params.cancellationToken);
        } catch (error) {
            if (this.IsCancellationError(error, params.cancellationToken)) {
                return this.BuildCancelledChatResult(startTime, {
                    error,
                    signal: params.cancellationToken,
                });
            }
            const classified = this.classifyCaughtError(error);
            return this.BuildErrorChatResult(startTime, classified, 'Error', this.VendorKey);
        }

        const failureError = this.checkProcessFailure(procResult);
        if (failureError) {
            return this.BuildErrorChatResult(startTime, failureError, 'Error', this.VendorKey);
        }

        try {
            const parsed = this.ParseJsonOutput(procResult.Stdout, procResult.Stderr, params.model);
            return this.buildSuccessChatResult(startTime, parsed, params.model, false);
        } catch (parseError) {
            const classified = this.classifyCaughtError(parseError);
            return this.BuildErrorChatResult(startTime, classified, 'Error', this.VendorKey);
        }
    }

    private createStreamIterable(
        spec: CliInvocationSpec,
        signal: AbortSignal | undefined
    ): AsyncIterable<CliStreamChunkResult> {
        const queue: CliStreamChunkResult[] = [];
        let failure: Error | null = null;
        let done = false;
        let wakeConsumer: (() => void) | null = null;

        const streamController = new AbortController();
        const relayCallerAbort = (): void => {
            if (!streamController.signal.aborted) {
                streamController.abort(signal?.reason);
            }
        };
        if (signal) {
            if (signal.aborted) {
                relayCallerAbort();
            } else {
                signal.addEventListener('abort', relayCallerAbort, { once: true });
            }
        }
        const detachCallerAbort = (): void => {
            signal?.removeEventListener('abort', relayCallerAbort);
        };

        const notify = (): void => {
            if (wakeConsumer) {
                const resolve = wakeConsumer;
                wakeConsumer = null;
                resolve();
            }
        };

        const runPromise = this.processRunner
            .RunStream(
                spec,
                (line) => this.handleStreamLine(line, queue, (err) => { failure = failure ?? err; }, notify),
                streamController.signal
            )
            .then((procResult) => {
                if (!failure) {
                    const procFailure = this.checkProcessFailure(procResult);
                    if (procFailure) {
                        failure = procFailure;
                    }
                }
            })
            .catch((error: unknown) => {
                if (this.IsCancellationError(error, signal) || streamController.signal.aborted) {
                    failure = error instanceof Error ? error : new Error(String(error));
                } else {
                    failure = this.classifyCaughtError(error);
                }
            })
            .finally(() => {
                done = true;
                detachCallerAbort();
                notify();
            });

        return {
            [Symbol.asyncIterator]: async function* (): AsyncGenerator<CliStreamChunkResult> {
                try {
                    while (true) {
                        while (queue.length > 0) {
                            yield queue.shift()!;
                        }
                        if (failure) {
                            throw failure;
                        }
                        if (done) {
                            break;
                        }
                        await new Promise<void>((resolve) => {
                            wakeConsumer = resolve;
                        });
                    }
                    await runPromise;
                } finally {
                    if (!done && !streamController.signal.aborted) {
                        streamController.abort(new Error('Stream consumer terminated early'));
                    }
                    detachCallerAbort();
                }
            },
        };
    }

    private handleStreamLine(
        line: string,
        queue: CliStreamChunkResult[],
        setFailure: (error: Error) => void,
        notify: () => void
    ): void {
        try {
            const parsed = this.ParseStreamLine(line);
            if (!parsed) {
                return;
            }
            if (parsed.ErrorMessage) {
                setFailure(ClassifyCliFailure(this.VendorKey, 1, parsed.ErrorMessage, line));
            } else {
                queue.push(parsed);
            }
            notify();
        } catch (error) {
            setFailure(this.classifyCaughtError(error));
            notify();
        }
    }

    private checkProcessFailure(procResult: CliProcessResult): CliHarnessError | null {
        if (procResult.TimedOut) {
            return ClassifyCliFailure(
                this.VendorKey,
                procResult.ExitCode,
                procResult.Stderr || 'CLI process timed out',
                procResult.Stdout,
                undefined,
                true
            );
        }
        if (procResult.ExitCode !== 0) {
            return ClassifyCliFailure(
                this.VendorKey,
                procResult.ExitCode,
                procResult.Stderr,
                procResult.Stdout
            );
        }
        return null;
    }

    private classifyCaughtError(error: unknown): CliHarnessError {
        if (error instanceof CliHarnessError) {
            return error;
        }
        const errno = error as NodeJS.ErrnoException;
        return ClassifyCliFailure(
            this.VendorKey,
            null,
            errno?.message ?? this.describeUnknownError(error),
            '',
            errno?.code ? errno : undefined
        );
    }

    private buildSuccessChatResult(
        startTime: Date,
        parsed: CliParsedResponse,
        requestedModel: string,
        usedWarmPool: boolean
    ): ChatResult {
        const endTime = new Date();
        const result = new ChatResult(true, startTime, endTime);
        result.statusText = 'OK';
        result.errorMessage = '';
        result.exception = null;
        result.data = {
            model: parsed.Model ?? requestedModel,
            choices: [this.buildAssistantChoice(parsed.Content, parsed.ThinkingContent)],
            usage: new ModelUsage(parsed.PromptTokens, parsed.CompletionTokens),
        };
        result.modelSpecificResponseDetails = {
            provider: this.VendorKey,
            model: result.data.model,
            usedWarmPool,
            ...(parsed.RawDetails ?? {}),
        };
        return result;
    }

    private buildAssistantChoice(content: string, thinking?: string): ChatResultChoice {
        return {
            index: 0,
            finish_reason: 'stop',
            message: {
                role: ChatMessageRole.assistant,
                content,
                ...(thinking ? { thinking } : {}),
            },
        };
    }

    private buildChunkUsage(chunk: CliStreamChunkResult): StreamUsageAccumulator | undefined {
        if (
            chunk.PromptTokens === undefined &&
            chunk.CompletionTokens === undefined &&
            chunk.TotalTokens === undefined
        ) {
            return undefined;
        }
        const promptTokens = chunk.PromptTokens ?? 0;
        const completionTokens = chunk.CompletionTokens ?? 0;
        return {
            promptTokens,
            completionTokens,
            totalTokens: chunk.TotalTokens ?? promptTokens + completionTokens,
        };
    }

    private extractMessageText(message: ChatMessage): string {
        if (typeof message.content === 'string') {
            return message.content;
        }
        return this.formatContentBlocks(message.content);
    }

    private formatContentBlocks(blocks: ChatMessageContentBlock[]): string {
        const parts: string[] = [];
        for (const block of blocks) {
            if (block.type === 'text') {
                parts.push(block.content);
            } else if (block.type === 'tool_result') {
                const label = block.toolName ? `Tool Result (${block.toolName})` : 'Tool Result';
                parts.push(`[${label}]: ${block.content}`);
            } else {
                parts.push(`[${block.type}: ${block.fileName ?? block.mimeType ?? 'attachment'}]`);
            }
        }
        return parts.join('\n');
    }

    private formatConversationTurns(
        turns: Array<{ Role: ChatMessageRole; Text: string }>,
        assistantPrefill?: string
    ): string {
        if (turns.length === 1 && turns[0].Role === ChatMessageRole.user && !assistantPrefill) {
            return turns[0].Text;
        }
        const sections = turns.map((turn) => {
            if (turn.Role === ChatMessageRole.assistant) {
                return `[Assistant]:\n${turn.Text}`;
            }
            if (turn.Role === ChatMessageRole.tool) {
                return `[Tool]:\n${turn.Text}`;
            }
            return `[User]:\n${turn.Text}`;
        });
        if (assistantPrefill) {
            sections.push(`[Assistant Prefix]:\n${assistantPrefill}`);
        }
        return sections.join('\n\n');
    }

    private parseApiKeyConfig(apiKey: string): CliHarnessConfig {
        const trimmed = apiKey?.trim();
        if (!trimmed || !trimmed.startsWith('{')) {
            return {};
        }
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return this.extractConfigFromSettings(parsed as Record<string, unknown>);
            }
            return {};
        } catch {
            return {};
        }
    }

    private extractConfigFromSettings(settings: Record<string, unknown> | undefined): CliHarnessConfig {
        if (!settings || typeof settings !== 'object') {
            return {};
        }
        const cfg: CliHarnessConfig = {};
        const readStr = (pascal: string, camel: string): string | undefined => {
            const v = settings[pascal] ?? settings[camel];
            return typeof v === 'string' ? v : undefined;
        };
        const readNum = (pascal: string, camel: string): number | undefined => {
            const v = settings[pascal] ?? settings[camel];
            return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
        };
        const readBool = (pascal: string, camel: string): boolean | undefined => {
            const v = settings[pascal] ?? settings[camel];
            return typeof v === 'boolean' ? v : undefined;
        };

        cfg.BinaryPath = readStr('BinaryPath', 'binaryPath');
        cfg.AccountSlotKey = readStr('AccountSlotKey', 'accountSlotKey');
        cfg.HomeDir = readStr('HomeDir', 'homeDir');
        cfg.XdgConfigHome = readStr('XdgConfigHome', 'xdgConfigHome');
        cfg.ClaudeConfigDir = readStr('ClaudeConfigDir', 'claudeConfigDir');
        cfg.CodexHome = readStr('CodexHome', 'codexHome');
        cfg.WorkingDirectory = readStr('WorkingDirectory', 'workingDirectory');
        cfg.TimeoutMs = readNum('TimeoutMs', 'timeoutMs');
        cfg.WarmPoolEnabled = readBool('WarmPoolEnabled', 'warmPoolEnabled');
        cfg.IdleTtlMs = readNum('IdleTtlMs', 'idleTtlMs');
        cfg.MaxTurnsPerWorker = readNum('MaxTurnsPerWorker', 'maxTurnsPerWorker');
        cfg.StripConflictingApiKeys = readBool('StripConflictingApiKeys', 'stripConflictingApiKeys');

        const extraArgs = settings['ExtraArgs'] ?? settings['extraArgs'];
        if (Array.isArray(extraArgs)) {
            cfg.ExtraArgs = extraArgs.filter((item): item is string => typeof item === 'string');
        }
        const envOverrides = settings['EnvOverrides'] ?? settings['envOverrides'];
        if (envOverrides !== null && typeof envOverrides === 'object' && !Array.isArray(envOverrides)) {
            const cleanEnv: Record<string, string> = {};
            for (const [k, v] of Object.entries(envOverrides as Record<string, unknown>)) {
                if (typeof v === 'string') {
                    cleanEnv[k] = v;
                }
            }
            cfg.EnvOverrides = cleanEnv;
        }

        return this.stripUndefinedConfigKeys(cfg);
    }

    private stripUndefinedConfigKeys(cfg: CliHarnessConfig): CliHarnessConfig {
        const result: CliHarnessConfig = {};
        if (cfg.BinaryPath !== undefined) result.BinaryPath = cfg.BinaryPath;
        if (cfg.AccountSlotKey !== undefined) result.AccountSlotKey = cfg.AccountSlotKey;
        if (cfg.HomeDir !== undefined) result.HomeDir = cfg.HomeDir;
        if (cfg.XdgConfigHome !== undefined) result.XdgConfigHome = cfg.XdgConfigHome;
        if (cfg.ClaudeConfigDir !== undefined) result.ClaudeConfigDir = cfg.ClaudeConfigDir;
        if (cfg.CodexHome !== undefined) result.CodexHome = cfg.CodexHome;
        if (cfg.WorkingDirectory !== undefined) result.WorkingDirectory = cfg.WorkingDirectory;
        if (cfg.TimeoutMs !== undefined) result.TimeoutMs = cfg.TimeoutMs;
        if (cfg.WarmPoolEnabled !== undefined) result.WarmPoolEnabled = cfg.WarmPoolEnabled;
        if (cfg.IdleTtlMs !== undefined) result.IdleTtlMs = cfg.IdleTtlMs;
        if (cfg.MaxTurnsPerWorker !== undefined) result.MaxTurnsPerWorker = cfg.MaxTurnsPerWorker;
        if (cfg.StripConflictingApiKeys !== undefined) result.StripConflictingApiKeys = cfg.StripConflictingApiKeys;
        if (cfg.ExtraArgs !== undefined) result.ExtraArgs = cfg.ExtraArgs;
        if (cfg.EnvOverrides !== undefined) result.EnvOverrides = cfg.EnvOverrides;
        return result;
    }

    private describeUnknownError(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
