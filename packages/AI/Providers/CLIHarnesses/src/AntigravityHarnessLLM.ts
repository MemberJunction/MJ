import { BaseLLM, ChatParams } from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { AntigravityAcpWorker, type AntigravityAcpWorkerOptions } from './AntigravityAcpWorker.js';
import { BaseHarnessLLM } from './BaseHarnessLLM.js';
import type { CliProcessPool } from './CliProcessPool.js';
import { ClassifyCliFailure } from './errors.js';
import {
    ExtractSingleJsonRecord,
    ExtractUsageTokens,
    ParseJsonRecord,
    ReadRecord,
    ReadString,
    type JsonRecord,
} from './jsonHelpers.js';
import type {
    CliInvocationSpec,
    CliParsedResponse,
    CliProcessRunner,
    CliStreamChunkResult,
    FormattedCliPrompt,
    WarmWorkerHandle,
    WarmWorkerKey,
} from './types.js';

/** Effort levels supported by the `agy --effort` CLI flag (`agy --help`). */
export type AntigravityEffortLevel = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Resolved effort-agnostic base model name and optional CLI `--effort` flag value. */
export interface ResolvedAntigravityModelEffort {
    /** Base model identifier passed to `agy --model` (e.g. `gemini-4-neon`, `claude-opus-5-5`). */
    Model: string;
    /** Optional reasoning effort passed to `agy --effort`. */
    Effort?: AntigravityEffortLevel;
}

const ANTIGRAVITY_EFFORT_LOW_MAX = 33; // Lower third of MJ 1-100 effort scale maps to agy `low`
const ANTIGRAVITY_EFFORT_MEDIUM_MAX = 66; // Middle third of MJ 1-100 effort scale maps to agy `medium`
const ANTIGRAVITY_EFFORT_HIGH_MAX = 90; // Upper band (67-90) of MJ 1-100 effort scale maps to agy `high`; 91-100 maps to `xhigh`
const PRE_SUFFIXED_EFFORT_PATTERN = /^(.*)-(none|low|medium|high|xhigh|max)$/i;

/** Maps MJ effort levels (named strings or 1-100 numeric scale) to `agy --effort` values. */
export function MapAntigravityEffortLevel(effortLevel?: string): AntigravityEffortLevel | undefined {
    if (!effortLevel) {
        return undefined;
    }
    const normalized = effortLevel.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (normalized === 'none') return 'none';
    if (normalized === 'low' || normalized === 'minimal') return 'low';
    if (normalized === 'medium' || normalized === 'med') return 'medium';
    if (normalized === 'high') return 'high';
    if (normalized === 'xhigh') return 'xhigh';
    if (normalized === 'max') return 'max';

    const numeric = Number(normalized);
    if (Number.isFinite(numeric) && numeric >= 1) {
        if (numeric <= ANTIGRAVITY_EFFORT_LOW_MAX) return 'low';
        if (numeric <= ANTIGRAVITY_EFFORT_MEDIUM_MAX) return 'medium';
        if (numeric <= ANTIGRAVITY_EFFORT_HIGH_MAX) return 'high';
        return 'xhigh';
    }
    return undefined;
}

/**
 * Resolves an effort-agnostic `APIName` (e.g. `gemini-4-neon`, `claude-opus-5-5`) plus MJ `effortLevel`
 * into the `agy --model` and `--effort` values. If a caller passes a pre-suffixed slug such as
 * `gemini-4-neon-high`, strips the trailing effort suffix so `--model` receives the base model and
 * `--effort` receives the explicit `effortLevel` (or the stripped suffix when `effortLevel` is unset).
 */
export function ResolveAntigravityModelAndEffort(
    requestedModel: string,
    effortLevel?: string
): ResolvedAntigravityModelEffort {
    const trimmedModel = requestedModel.trim();
    const explicitEffort = MapAntigravityEffortLevel(effortLevel);
    const suffixMatch = PRE_SUFFIXED_EFFORT_PATTERN.exec(trimmedModel);
    if (suffixMatch && suffixMatch[1]) {
        const suffixEffort = suffixMatch[2].toLowerCase() as AntigravityEffortLevel;
        return {
            Model: suffixMatch[1],
            Effort: explicitEffort ?? suffixEffort,
        };
    }
    return {
        Model: trimmedModel,
        Effort: explicitEffort,
    };
}

/** Factory signature for creating an Antigravity ACP warm worker (injectable for tests). */
export type AntigravityAcpWorkerFactory = (
    options: AntigravityAcpWorkerOptions
) => Promise<WarmWorkerHandle>;

/**
 * MemberJunction LLM driver for the local Antigravity CLI (`agy`).
 *
 * Supports warm process pooling via `agy acp` (JSON-RPC 2.0 over stdio, opening a fresh
 * `session/new` per `ChatCompletion` turn for zero cross-call bleed) with automatic fallback
 * to one-shot `agy -p` if ACP initialization is unavailable.
 */
@RegisterClass(BaseLLM, 'AntigravityHarnessLLM')
export class AntigravityHarnessLLM extends BaseHarnessLLM {
    private readonly acpWorkerFactory: AntigravityAcpWorkerFactory;
    private emittedTextDeltas = false;
    private emittedThinkingDeltas = false;

    constructor(
        apiKey: string = '',
        processRunner?: CliProcessRunner,
        processPool?: CliProcessPool,
        acpWorkerFactory?: AntigravityAcpWorkerFactory
    ) {
        super(apiKey, processRunner, processPool);
        this.acpWorkerFactory = acpWorkerFactory ?? ((opts) => AntigravityAcpWorker.Create(opts));
    }

    /** @inheritdoc */
    protected override resetStreamingState(): void {
        super.resetStreamingState();
        this.emittedTextDeltas = false;
        this.emittedThinkingDeltas = false;
    }

    /** @inheritdoc */
    public override get SupportsWarmPooling(): boolean {
        return true;
    }

    /** @inheritdoc */
    public override get VendorKey(): string {
        return 'Antigravity CLI';
    }

    /** @inheritdoc */
    protected override get DefaultBinaryName(): string {
        return 'agy';
    }

    /** @inheritdoc */
    protected override get ConflictingApiKeyEnvVars(): string[] {
        return ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTIGRAVITY_API_KEY'];
    }

    /** @inheritdoc */
    protected override CreateWarmWorker(
        key: WarmWorkerKey,
        params: ChatParams
    ): Promise<WarmWorkerHandle> {
        const cfg = this.ResolveConfig();
        const resolved = ResolveAntigravityModelAndEffort(key.Model, params.effortLevel);
        return this.acpWorkerFactory({
            BinaryPath: this.ResolveBinaryPath(),
            Model: resolved.Model,
            Effort: resolved.Effort,
            Env: this.BuildProcessEnvironment(),
            Cwd: cfg.WorkingDirectory || process.cwd(),
            TurnTimeoutMs: this.ResolveTimeoutMs(),
            VendorKey: this.VendorKey,
        });
    }

    /** @inheritdoc */
    protected override BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        streaming: boolean
    ): CliInvocationSpec {
        const cfg = this.ResolveConfig();
        const useStdinStream = this.ExceedsInlineArgLimit(formatted.CombinedPrompt);
        const outputFormat = streaming || useStdinStream ? 'stream-json' : 'json';
        const args: string[] = [
            '--mode',
            'plan',
            '--disable-slash-commands',
        ];
        if (useStdinStream) {
            args.push('--input-format', 'stream-json');
        }
        const resolved = ResolveAntigravityModelAndEffort(params.model, params.effortLevel);
        args.push('--output-format', outputFormat, '--model', resolved.Model);

        if (resolved.Effort) {
            args.push('--effort', resolved.Effort);
        }
        if (cfg.ExtraArgs?.length) {
            args.push(...cfg.ExtraArgs);
        }

        // Always place `-p` immediately before its prompt argument (no trailing flags after `-p`).
        if (useStdinStream) {
            args.push('-p', '');
            return {
                Command: this.ResolveBinaryPath(),
                Args: args,
                Stdin: `${JSON.stringify({ event: 'user', message: { content: formatted.CombinedPrompt } })}\n`,
                Env: this.BuildProcessEnvironment(),
                Cwd: cfg.WorkingDirectory,
                TimeoutMs: this.ResolveTimeoutMs(),
            };
        }

        args.push('-p', formatted.CombinedPrompt);
        return {
            Command: this.ResolveBinaryPath(),
            Args: args,
            Env: this.BuildProcessEnvironment(),
            Cwd: cfg.WorkingDirectory,
            TimeoutMs: this.ResolveTimeoutMs(),
        };
    }

    /** @inheritdoc */
    protected override ParseJsonOutput(
        stdout: string,
        stderr: string,
        requestedModel: string
    ): CliParsedResponse {
        const single = ExtractSingleJsonRecord(stdout);
        if (single) {
            return this.parseSingleJsonPayload(single, stdout, requestedModel);
        }

        const aggregated = this.aggregateNdjsonOutput(stdout, requestedModel);
        if (aggregated) {
            return aggregated;
        }

        const trimmed = stdout.trim();
        if (trimmed.length > 0) {
            return {
                Content: trimmed,
                Model: requestedModel,
                PromptTokens: 0,
                CompletionTokens: 0,
                TotalTokens: 0,
            };
        }

        throw ClassifyCliFailure(this.VendorKey, 1, stderr || 'Empty response from Antigravity CLI', stdout);
    }

    /** @inheritdoc */
    protected override ParseStreamLine(line: string): CliStreamChunkResult | null {
        const raw = ParseJsonRecord(line);
        if (!raw) {
            return null;
        }

        const eventType = ReadString(raw, 'type') ?? ReadString(raw, 'event');
        const model =
            ReadString(raw, 'model') ??
            ReadString(ReadRecord(raw, 'message'), 'model') ??
            ReadString(ReadRecord(raw, 'init'), 'model');

        switch (eventType) {
            case 'step_update':
                return this.parseStepUpdateEvent(raw, model);
            case 'text':
            case 'text_delta':
                return this.parseIncrementalTextEvent(raw, model);
            case 'assistant':
            case 'message':
                return this.parseSummaryAssistantEvent(raw, model);
            case 'thinking':
            case 'thought':
            case 'thinking_delta':
                return this.parseThinkingEvent(raw, model);
            case 'usage':
                return this.parseUsageEvent(raw, model);
            case 'result':
            case 'turn_complete':
            case 'complete':
            case 'done':
                return this.parseResultEvent(raw, model);
            case 'error':
                return {
                    ErrorMessage:
                        ReadString(raw, 'message') ??
                        ReadString(raw, 'error') ??
                        'Antigravity CLI reported an error',
                };
            default:
                return this.parseFallbackEvent(raw, model);
        }
    }

    private parseSingleJsonPayload(
        raw: JsonRecord,
        stdout: string,
        requestedModel: string
    ): CliParsedResponse {
        const resultObj = ReadRecord(raw, 'result');
        const status = ReadString(resultObj, 'status');
        if (raw['is_error'] === true || status?.toUpperCase() === 'ERROR') {
            const errMsg =
                ReadString(raw, 'error') ??
                ReadString(raw, 'message') ??
                ReadString(resultObj, 'response') ??
                'Antigravity CLI returned an error result';
            throw ClassifyCliFailure(this.VendorKey, 1, errMsg, stdout);
        }

        const content =
            ReadString(resultObj, 'response') ??
            ReadString(resultObj, 'text') ??
            ReadString(raw, 'response') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'text') ??
            this.extractMessageBlocksText(ReadRecord(raw, 'message')) ??
            '';
        const usageObj =
            ReadRecord(raw, 'usage_metadata') ??
            ReadRecord(raw, 'usage') ??
            ReadRecord(resultObj, 'usage_metadata') ??
            ReadRecord(resultObj, 'usage');
        const tokens = ExtractUsageTokens(usageObj);

        return {
            Content: content,
            Model: ReadString(raw, 'model') ?? ReadString(resultObj, 'model') ?? requestedModel,
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            ThinkingContent: ReadString(raw, 'thinking') ?? ReadString(raw, 'thought'),
        };
    }

    private aggregateNdjsonOutput(stdout: string, requestedModel: string): CliParsedResponse | null {
        const prevTextFlag = this.emittedTextDeltas;
        const prevThinkingFlag = this.emittedThinkingDeltas;
        this.emittedTextDeltas = false;
        this.emittedThinkingDeltas = false;

        try {
            const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
            let text = '';
            let thinking = '';
            let finalContent = '';
            let model = requestedModel;
            let promptTokens = 0;
            let completionTokens = 0;
            let totalTokens = 0;
            let parsedAny = false;

            for (const line of lines) {
                const chunk = this.ParseStreamLine(line);
                if (!chunk) {
                    continue;
                }
                parsedAny = true;
                if (chunk.ErrorMessage) {
                    throw ClassifyCliFailure(this.VendorKey, 1, chunk.ErrorMessage, stdout);
                }
                if (chunk.TextDelta) text += chunk.TextDelta;
                if (chunk.ThinkingDelta) thinking += chunk.ThinkingDelta;
                if (chunk.FinalContent) finalContent = chunk.FinalContent;
                if (chunk.Model) model = chunk.Model;
                if (chunk.PromptTokens !== undefined) promptTokens = chunk.PromptTokens;
                if (chunk.CompletionTokens !== undefined) completionTokens = chunk.CompletionTokens;
                if (chunk.TotalTokens !== undefined) totalTokens = chunk.TotalTokens;
            }

            if (!parsedAny) {
                return null;
            }
            return {
                Content: text || finalContent,
                Model: model,
                PromptTokens: promptTokens,
                CompletionTokens: completionTokens,
                TotalTokens: totalTokens || promptTokens + completionTokens,
                ThinkingContent: thinking.trim() || undefined,
            };
        } finally {
            this.emittedTextDeltas = prevTextFlag;
            this.emittedThinkingDeltas = prevThinkingFlag;
        }
    }

    private parseStepUpdateEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const stepUpdate = ReadRecord(raw, 'step_update');
        if (!stepUpdate) {
            return null;
        }
        const stepType = ReadString(stepUpdate, 'step_type');
        const text =
            ReadString(stepUpdate, 'text_delta') ??
            ReadString(stepUpdate, 'text') ??
            ReadString(stepUpdate, 'content');
        if (stepType === 'agent_response' && text) {
            this.emittedTextDeltas = true;
            return { TextDelta: text, Model: model };
        }
        if (stepType === 'thinking' && text) {
            this.emittedThinkingDeltas = true;
            return { ThinkingDelta: text, Model: model };
        }
        return null;
    }

    private parseIncrementalTextEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const text =
            ReadString(raw, 'delta') ??
            ReadString(raw, 'text') ??
            ReadString(raw, 'content');
        if (!text) {
            return null;
        }
        this.emittedTextDeltas = true;
        return { TextDelta: text, Model: model };
    }

    private parseSummaryAssistantEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const text =
            ReadString(raw, 'text') ??
            ReadString(raw, 'delta') ??
            ReadString(raw, 'content') ??
            this.extractMessageBlocksText(ReadRecord(raw, 'message'));
        if (!text) {
            return model ? { Model: model } : null;
        }
        if (this.emittedTextDeltas) {
            return { FinalContent: text, Model: model };
        }
        return { TextDelta: text, Model: model };
    }

    private parseThinkingEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const thought =
            ReadString(raw, 'text') ??
            ReadString(raw, 'thought') ??
            ReadString(raw, 'delta');
        if (!thought) {
            return null;
        }
        this.emittedThinkingDeltas = true;
        return { ThinkingDelta: thought, Model: model };
    }

    private parseUsageEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const usageObj = ReadRecord(raw, 'usage_metadata') ?? ReadRecord(raw, 'usage') ?? raw;
        const tokens = ExtractUsageTokens(usageObj);
        return {
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            Model: model,
        };
    }

    private parseResultEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const resultObj = ReadRecord(raw, 'result');
        const status = ReadString(resultObj, 'status');
        const text =
            ReadString(resultObj, 'response') ??
            ReadString(resultObj, 'text') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'response') ??
            ReadString(raw, 'text') ??
            '';
        if (raw['is_error'] === true || status?.toUpperCase() === 'ERROR') {
            return { ErrorMessage: text || 'Antigravity CLI reported a failed turn' };
        }
        const usageObj =
            ReadRecord(raw, 'usage_metadata') ??
            ReadRecord(raw, 'usage') ??
            ReadRecord(resultObj, 'usage_metadata') ??
            ReadRecord(resultObj, 'usage');
        const tokens = ExtractUsageTokens(usageObj);
        return {
            IsFinal: true,
            FinalContent: text || undefined,
            Model: model ?? ReadString(resultObj, 'model'),
            PromptTokens: usageObj ? tokens.PromptTokens : undefined,
            CompletionTokens: usageObj ? tokens.CompletionTokens : undefined,
            TotalTokens: usageObj ? tokens.TotalTokens : undefined,
        };
    }

    private parseFallbackEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const resultObj = ReadRecord(raw, 'result');
        const status = ReadString(resultObj, 'status');
        const errorText = ReadString(raw, 'error') ?? ReadString(ReadRecord(raw, 'error'), 'message');
        if (raw['is_error'] === true || errorText || status?.toUpperCase() === 'ERROR') {
            return {
                ErrorMessage:
                    errorText ??
                    ReadString(raw, 'message') ??
                    ReadString(resultObj, 'response') ??
                    ReadString(raw, 'result') ??
                    'Antigravity CLI reported an error',
            };
        }
        const responseText =
            ReadString(raw, 'response') ??
            ReadString(resultObj, 'response') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'text');
        if (responseText === undefined) {
            return null;
        }
        const usageObj = ReadRecord(raw, 'usage_metadata') ?? ReadRecord(raw, 'usage');
        const tokens = ExtractUsageTokens(usageObj);
        return {
            IsFinal: true,
            FinalContent: responseText,
            Model: model,
            PromptTokens: usageObj ? tokens.PromptTokens : undefined,
            CompletionTokens: usageObj ? tokens.CompletionTokens : undefined,
            TotalTokens: usageObj ? tokens.TotalTokens : undefined,
        };
    }

    private extractMessageBlocksText(messageObj: JsonRecord | undefined): string {
        if (!messageObj) {
            return '';
        }
        const content = messageObj['content'];
        if (typeof content === 'string') {
            return content;
        }
        if (!Array.isArray(content)) {
            return '';
        }
        const parts: string[] = [];
        for (const block of content) {
            if (block !== null && typeof block === 'object' && !Array.isArray(block)) {
                const record = block as JsonRecord;
                const blockType = ReadString(record, 'type');
                if (blockType === 'text' || blockType === undefined) {
                    const blockText = ReadString(record, 'text');
                    if (blockText) {
                        parts.push(blockText);
                    }
                }
            }
        }
        return parts.join('');
    }
}
