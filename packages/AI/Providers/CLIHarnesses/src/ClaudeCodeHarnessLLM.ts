import { BaseLLM, ChatParams } from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { BaseHarnessLLM } from './BaseHarnessLLM.js';
import { ClassifyCliFailure } from './errors.js';
import {
    ExtractSingleJsonRecord,
    ExtractUsageTokens,
    MapStandardEffortLevel,
    ParseJsonRecord,
    ReadRecord,
    ReadString,
    type JsonRecord,
} from './jsonHelpers.js';
import type {
    CliInvocationSpec,
    CliParsedResponse,
    CliStreamChunkResult,
    FormattedCliPrompt,
} from './types.js';

/**
 * MemberJunction LLM driver for the local Claude Code CLI (`claude`).
 *
 * Uses one-shot stateless subprocess invocations with `--no-session-persistence` and
 * `--tools ""` (disabling agentic filesystem/shell tools) so each `ChatCompletion` is a
 * clean, isolated LLM turn with zero cross-call bleed.
 */
@RegisterClass(BaseLLM, 'ClaudeCodeHarnessLLM')
export class ClaudeCodeHarnessLLM extends BaseHarnessLLM {
    private emittedTextDeltas = false;
    private emittedThinkingDeltas = false;

    /** @inheritdoc */
    public override get SupportsWarmPooling(): boolean {
        return false;
    }

    /** @inheritdoc */
    public override get VendorKey(): string {
        return 'Claude Code CLI';
    }

    /** @inheritdoc */
    protected override get DefaultBinaryName(): string {
        return 'claude';
    }

    /** @inheritdoc */
    protected override get ConflictingApiKeyEnvVars(): string[] {
        return ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
    }

    /** @inheritdoc */
    protected override resetStreamingState(): void {
        super.resetStreamingState();
        this.emittedTextDeltas = false;
        this.emittedThinkingDeltas = false;
    }

    /** @inheritdoc */
    protected override BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        streaming: boolean
    ): CliInvocationSpec {
        const cfg = this.ResolveConfig();
        const args: string[] = [
            '-p',
            '--output-format',
            streaming ? 'stream-json' : 'json',
        ];
        if (streaming) {
            args.push('--verbose');
        }
        args.push(
            '--tools',
            '',
            '--no-session-persistence',
            '--model',
            params.model
        );

        const effort = this.mapClaudeEffort(params.effortLevel);
        if (effort) {
            args.push('--effort', effort);
        }

        const inlineSystemPrompt =
            formatted.SystemPrompt !== undefined && !this.ExceedsInlineArgLimit(formatted.SystemPrompt);
        if (inlineSystemPrompt && formatted.SystemPrompt) {
            args.push('--system-prompt', formatted.SystemPrompt);
        }

        if (cfg.ExtraArgs?.length) {
            args.push(...cfg.ExtraArgs);
        }

        return {
            Command: this.ResolveBinaryPath(),
            Args: args,
            Stdin: inlineSystemPrompt ? formatted.UserPrompt : formatted.CombinedPrompt,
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
        const parsed = ExtractSingleJsonRecord(stdout);
        if (!parsed) {
            throw ClassifyCliFailure(
                this.VendorKey,
                1,
                stderr || 'Invalid JSON response from Claude Code CLI',
                stdout
            );
        }

        const resultText = ReadString(parsed, 'result') ?? '';
        const errorText = ReadString(parsed, 'error') ?? ReadString(ReadRecord(parsed, 'error'), 'message');
        if (parsed['is_error'] === true) {
            throw ClassifyCliFailure(
                this.VendorKey,
                1,
                errorText || resultText || stderr || 'Claude Code CLI reported an error',
                stdout
            );
        }

        const tokens = ExtractUsageTokens(ReadRecord(parsed, 'usage'));
        const model = this.extractReportedModel(parsed) ?? requestedModel;
        return {
            Content: resultText,
            Model: model,
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
        };
    }

    /** @inheritdoc */
    protected override ParseStreamLine(line: string): CliStreamChunkResult | null {
        const raw = ParseJsonRecord(line);
        if (!raw) {
            return null;
        }

        const eventType = ReadString(raw, 'type');
        switch (eventType) {
            case 'assistant':
                return this.parseAssistantMessageEvent(raw);
            case 'content_block_delta':
                return this.parseContentBlockDelta(raw);
            case 'stream_event':
                return this.parseWrappedStreamEvent(raw);
            case 'result':
                return this.parseResultEvent(raw);
            case 'error':
                return {
                    ErrorMessage:
                        ReadString(raw, 'message') ??
                        ReadString(ReadRecord(raw, 'error'), 'message') ??
                        'Claude Code CLI reported an error',
                };
            default:
                return null;
        }
    }

    private mapClaudeEffort(effortLevel?: string): string | undefined {
        const trimmed = effortLevel?.trim().toLowerCase();
        if (trimmed === 'max') {
            return 'max';
        }
        return MapStandardEffortLevel(effortLevel);
    }

    private parseAssistantMessageEvent(raw: JsonRecord): CliStreamChunkResult | null {
        const message = ReadRecord(raw, 'message');
        const model = ReadString(message, 'model');
        const content = message?.['content'];
        if (!Array.isArray(content)) {
            return null;
        }
        const textParts: string[] = [];
        const thinkingParts: string[] = [];
        for (const block of content) {
            if (block === null || typeof block !== 'object' || Array.isArray(block)) {
                continue;
            }
            const record = block as JsonRecord;
            const blockType = ReadString(record, 'type');
            if (blockType === 'text') {
                const text = ReadString(record, 'text');
                if (text) textParts.push(text);
            } else if (blockType === 'thinking') {
                const thought = ReadString(record, 'thinking') ?? ReadString(record, 'text');
                if (thought) thinkingParts.push(thought);
            }
        }
        if (textParts.length === 0 && thinkingParts.length === 0) {
            return model ? { Model: model } : null;
        }
        const combinedText = textParts.length > 0 ? textParts.join('') : undefined;
        const combinedThinking = thinkingParts.length > 0 ? thinkingParts.join('') : undefined;
        return {
            TextDelta: this.emittedTextDeltas ? undefined : combinedText,
            FinalContent: this.emittedTextDeltas ? combinedText : undefined,
            ThinkingDelta: this.emittedThinkingDeltas ? undefined : combinedThinking,
            Model: model,
        };
    }

    private parseWrappedStreamEvent(raw: JsonRecord): CliStreamChunkResult | null {
        const inner = ReadRecord(raw, 'event');
        if (!inner) {
            return null;
        }
        if (ReadString(inner, 'type') === 'content_block_delta') {
            return this.parseContentBlockDelta(inner);
        }
        return null;
    }

    private parseContentBlockDelta(raw: JsonRecord): CliStreamChunkResult | null {
        const delta = ReadRecord(raw, 'delta');
        if (!delta) {
            return null;
        }
        const deltaType = ReadString(delta, 'type');
        if (deltaType === 'text_delta') {
            const text = ReadString(delta, 'text');
            if (text) {
                this.emittedTextDeltas = true;
                return { TextDelta: text };
            }
            return null;
        }
        if (deltaType === 'thinking_delta') {
            const thinking = ReadString(delta, 'thinking');
            if (thinking) {
                this.emittedThinkingDeltas = true;
                return { ThinkingDelta: thinking };
            }
            return null;
        }
        return null;
    }

    private parseResultEvent(raw: JsonRecord): CliStreamChunkResult {
        const resultText = ReadString(raw, 'result') ?? '';
        if (raw['is_error'] === true) {
            return { ErrorMessage: resultText || 'Claude Code CLI reported an error' };
        }
        const usageObj = ReadRecord(raw, 'usage');
        const tokens = ExtractUsageTokens(usageObj);
        return {
            IsFinal: true,
            FinalContent: resultText || undefined,
            Model: this.extractReportedModel(raw),
            PromptTokens: usageObj ? tokens.PromptTokens : undefined,
            CompletionTokens: usageObj ? tokens.CompletionTokens : undefined,
            TotalTokens: usageObj ? tokens.TotalTokens : undefined,
        };
    }

    private extractReportedModel(raw: JsonRecord): string | undefined {
        const direct = ReadString(raw, 'model');
        if (direct) {
            return direct;
        }
        const modelUsage = ReadRecord(raw, 'modelUsage');
        if (modelUsage) {
            const keys = Object.keys(modelUsage);
            if (keys.length > 0) {
                return keys[0];
            }
        }
        return undefined;
    }
}
