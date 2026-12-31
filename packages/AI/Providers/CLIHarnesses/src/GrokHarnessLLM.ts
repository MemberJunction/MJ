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
 * MemberJunction LLM driver for the local xAI Grok Build CLI (`grok`).
 *
 * Uses lightweight one-shot CLI invocations riding the local `leader.sock` daemon
 * (`SupportsWarmPooling = false`), disabling agentic tools (`--tools ""`) and defaulting
 * high/max effort to `xhigh` for `grok-4.7`.
 */
@RegisterClass(BaseLLM, 'GrokHarnessLLM')
export class GrokHarnessLLM extends BaseHarnessLLM {
    /** @inheritdoc */
    public override get SupportsWarmPooling(): boolean {
        return false;
    }

    /** @inheritdoc */
    public override get VendorKey(): string {
        return 'Grok Build CLI';
    }

    /** @inheritdoc */
    protected override get DefaultBinaryName(): string {
        return 'grok';
    }

    /** @inheritdoc */
    protected override get ConflictingApiKeyEnvVars(): string[] {
        return ['XAI_API_KEY', 'GROK_API_KEY'];
    }

    /** @inheritdoc */
    protected override BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        streaming: boolean
    ): CliInvocationSpec {
        const cfg = this.ResolveConfig();
        const useStdin = this.ExceedsInlineArgLimit(formatted.CombinedPrompt);
        const reasoningEffort = this.mapGrokReasoningEffort(params.model, params.effortLevel);
        const args: string[] = [
            '-p',
            useStdin ? '-' : formatted.CombinedPrompt,
            '--model',
            params.model,
            '--reasoning-effort',
            reasoningEffort,
            '--tools',
            '',
            '--output-format',
            streaming ? 'stream-json' : 'json',
        ];

        if (cfg.ExtraArgs?.length) {
            args.push(...cfg.ExtraArgs);
        }

        return {
            Command: this.ResolveBinaryPath(),
            Args: args,
            Stdin: useStdin ? formatted.CombinedPrompt : undefined,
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

        throw ClassifyCliFailure(
            this.VendorKey,
            1,
            stderr || 'Invalid JSON response from Grok Build CLI',
            stdout
        );
    }

    /** @inheritdoc */
    protected override ParseStreamLine(line: string): CliStreamChunkResult | null {
        const raw = ParseJsonRecord(line);
        if (!raw) {
            return null;
        }

        const eventType = ReadString(raw, 'type') ?? ReadString(raw, 'event');
        const model = ReadString(raw, 'model');

        switch (eventType) {
            case 'assistant':
            case 'text':
            case 'text_delta':
            case 'delta': {
                const text =
                    ReadString(raw, 'delta') ??
                    ReadString(raw, 'text') ??
                    ReadString(raw, 'content');
                return text ? { TextDelta: text, Model: model } : null;
            }
            case 'thinking':
            case 'thinking_delta':
            case 'reasoning':
            case 'reasoning_delta': {
                const thought =
                    ReadString(raw, 'delta') ??
                    ReadString(raw, 'reasoning') ??
                    ReadString(raw, 'thinking') ??
                    ReadString(raw, 'text');
                return thought ? { ThinkingDelta: thought, Model: model } : null;
            }
            case 'usage':
                return this.parseUsageEvent(raw, model);
            case 'result':
            case 'done':
            case 'complete':
                return this.parseResultEvent(raw, model);
            case 'error':
                return {
                    ErrorMessage:
                        ReadString(raw, 'message') ??
                        ReadString(raw, 'error') ??
                        'Grok Build CLI reported an error',
                };
            default:
                return this.parseFallbackEvent(raw, model);
        }
    }

    private mapGrokReasoningEffort(model: string, effortLevel?: string): 'low' | 'medium' | 'high' | 'xhigh' {
        const isGrok47 = model.trim().toLowerCase().includes('grok-4.7');
        const trimmed = effortLevel?.trim().toLowerCase();
        if (!trimmed) {
            return isGrok47 ? 'xhigh' : 'high';
        }
        if (trimmed === 'xhigh' || trimmed === 'max') {
            return 'xhigh';
        }
        const standard = MapStandardEffortLevel(trimmed);
        if (standard === 'low' || standard === 'medium') {
            return standard;
        }
        return isGrok47 ? 'xhigh' : 'high';
    }

    private parseSingleJsonPayload(
        raw: JsonRecord,
        stdout: string,
        requestedModel: string
    ): CliParsedResponse {
        const errorText = ReadString(raw, 'error') ?? ReadString(ReadRecord(raw, 'error'), 'message');
        if (raw['is_error'] === true || errorText) {
            throw ClassifyCliFailure(
                this.VendorKey,
                1,
                errorText || 'Grok Build CLI returned an error',
                stdout
            );
        }

        const content =
            ReadString(raw, 'response') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'content') ??
            ReadString(raw, 'text') ??
            '';
        const tokens = ExtractUsageTokens(ReadRecord(raw, 'usage'));
        return {
            Content: content,
            Model: ReadString(raw, 'model') ?? requestedModel,
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            ThinkingContent: ReadString(raw, 'reasoning') ?? ReadString(raw, 'thinking'),
        };
    }

    private aggregateNdjsonOutput(stdout: string, requestedModel: string): CliParsedResponse | null {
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
    }

    private parseUsageEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const tokens = ExtractUsageTokens(ReadRecord(raw, 'usage') ?? raw);
        return {
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            Model: model,
        };
    }

    private parseResultEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const text =
            ReadString(raw, 'response') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'content') ??
            ReadString(raw, 'text') ??
            '';
        if (raw['is_error'] === true) {
            return { ErrorMessage: text || 'Grok Build CLI reported an error' };
        }
        const usageObj = ReadRecord(raw, 'usage');
        const tokens = ExtractUsageTokens(usageObj);
        return {
            IsFinal: true,
            FinalContent: text || undefined,
            Model: model,
            PromptTokens: usageObj ? tokens.PromptTokens : undefined,
            CompletionTokens: usageObj ? tokens.CompletionTokens : undefined,
            TotalTokens: usageObj ? tokens.TotalTokens : undefined,
        };
    }

    private parseFallbackEvent(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const errorText = ReadString(raw, 'error') ?? ReadString(ReadRecord(raw, 'error'), 'message');
        if (raw['is_error'] === true || errorText) {
            return {
                ErrorMessage:
                    errorText ??
                    ReadString(raw, 'message') ??
                    ReadString(raw, 'result') ??
                    'Grok Build CLI reported an error',
            };
        }
        const responseText =
            ReadString(raw, 'response') ??
            ReadString(raw, 'result') ??
            ReadString(raw, 'content') ??
            ReadString(raw, 'text');
        if (responseText === undefined) {
            return null;
        }
        const usageObj = ReadRecord(raw, 'usage');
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
}
