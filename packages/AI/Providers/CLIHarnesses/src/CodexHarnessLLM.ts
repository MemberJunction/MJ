import { BaseLLM, ChatParams } from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { BaseHarnessLLM } from './BaseHarnessLLM.js';
import { ClassifyCliFailure } from './errors.js';
import {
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
 * MemberJunction LLM driver for the local OpenAI Codex CLI (`codex exec --json`).
 *
 * Uses stateless one-shot `codex exec` invocations in `--sandbox read-only` mode with
 * prompts piped via stdin (`'-'`) so prompts never overflow argv limits.
 */
@RegisterClass(BaseLLM, 'CodexHarnessLLM')
export class CodexHarnessLLM extends BaseHarnessLLM {
    /** @inheritdoc */
    public override get SupportsWarmPooling(): boolean {
        return false;
    }

    /** @inheritdoc */
    public override get VendorKey(): string {
        return 'Codex CLI';
    }

    /** @inheritdoc */
    protected override get DefaultBinaryName(): string {
        return 'codex';
    }

    /** @inheritdoc */
    protected override get ConflictingApiKeyEnvVars(): string[] {
        return ['OPENAI_API_KEY', 'CODEX_API_KEY'];
    }

    /** @inheritdoc */
    protected override BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        _streaming: boolean
    ): CliInvocationSpec {
        const cfg = this.ResolveConfig();
        const args: string[] = [
            'exec',
            '--json',
            '--sandbox',
            'read-only',
            '--skip-git-repo-check',
            '--model',
            params.model,
        ];

        const mappedEffort = this.mapCodexEffort(params.effortLevel);
        if (mappedEffort) {
            args.push('-c', `model_reasoning_effort="${mappedEffort}"`);
        }

        if (cfg.ExtraArgs?.length) {
            args.push(...cfg.ExtraArgs);
        }

        args.push('-');

        return {
            Command: this.ResolveBinaryPath(),
            Args: args,
            Stdin: formatted.CombinedPrompt,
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
            throw ClassifyCliFailure(
                this.VendorKey,
                1,
                stderr || 'Invalid NDJSON response from Codex CLI',
                stdout
            );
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

    /** @inheritdoc */
    protected override ParseStreamLine(line: string): CliStreamChunkResult | null {
        const raw = ParseJsonRecord(line);
        if (!raw) {
            return null;
        }

        const eventType = ReadString(raw, 'type');
        const model = ReadString(raw, 'model');

        switch (eventType) {
            case 'assistant_message':
            case 'agent_message': {
                const text = ReadString(raw, 'message') ?? ReadString(raw, 'text');
                return text ? { TextDelta: text, Model: model } : null;
            }
            case 'item.completed':
                return this.parseItemCompleted(raw, model);
            case 'token_count':
            case 'usage':
                return this.parseUsage(raw, model);
            case 'task_complete':
            case 'turn_complete':
            case 'turn.completed':
                return this.parseTurnCompleted(raw, model);
            case 'error':
            case 'turn.failed': {
                const errObj = ReadRecord(raw, 'error');
                return {
                    ErrorMessage:
                        ReadString(raw, 'message') ??
                        ReadString(errObj, 'message') ??
                        'Codex CLI reported an error',
                };
            }
            default:
                return null;
        }
    }

    private mapCodexEffort(effortLevel?: string): string | undefined {
        const trimmed = effortLevel?.trim().toLowerCase();
        if (trimmed === 'xhigh') {
            return 'xhigh';
        }
        return MapStandardEffortLevel(effortLevel);
    }

    private parseItemCompleted(raw: JsonRecord, model: string | undefined): CliStreamChunkResult | null {
        const item = ReadRecord(raw, 'item');
        if (!item) {
            return null;
        }
        const itemType = ReadString(item, 'type');
        const text = ReadString(item, 'text') ?? ReadString(item, 'message');
        if (!text) {
            return null;
        }
        if (itemType === 'agent_message' || itemType === 'assistant_message') {
            return { TextDelta: text, Model: model };
        }
        if (itemType === 'reasoning') {
            return { ThinkingDelta: text, Model: model };
        }
        return null;
    }

    private parseUsage(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const usageObj = ReadRecord(raw, 'usage') ?? raw;
        const tokens = ExtractUsageTokens(usageObj);
        return {
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            Model: model,
        };
    }

    private parseTurnCompleted(raw: JsonRecord, model: string | undefined): CliStreamChunkResult {
        const usageObj = ReadRecord(raw, 'usage');
        const tokens = ExtractUsageTokens(usageObj);
        const text =
            ReadString(raw, 'last_agent_message') ??
            ReadString(raw, 'message') ??
            ReadString(raw, 'text');
        return {
            IsFinal: true,
            FinalContent: text || undefined,
            Model: model,
            PromptTokens: usageObj ? tokens.PromptTokens : undefined,
            CompletionTokens: usageObj ? tokens.CompletionTokens : undefined,
            TotalTokens: usageObj ? tokens.TotalTokens : undefined,
        };
    }
}
