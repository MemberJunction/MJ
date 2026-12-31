/**
 * @fileoverview MJServer's implementation of the task-graph `TaskPromptRunner` seam.
 *
 * The third sibling of {@link TaskGraphAgentRunner} and {@link TaskGraphActionRunner}, and here for
 * the same reason: the dispatcher knows *when* a prompt-assigned node should run and nothing about
 * how a prompt executes. The AI engine depends on the entity layer the dispatcher also builds on, so
 * importing it into `@memberjunction/task-graph` would make every consumer of durable execution load
 * the prompt engine too.
 *
 * **Why prompt nodes matter enough to have their own runner.** The `User Onboarding Flow Agent`
 * ships with six of them. Until this existed, every one of its steps was refused at submission and
 * the agent could not run at all — the refusal was correct (a persisted step nothing can execute
 * waits forever) but it made a shipped workflow unusable rather than merely unfinished.
 *
 * @module @memberjunction/server
 */
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams, ToPromptTemplateValue, type AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { LogError } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { TaskPromptRunner, TaskPromptRunParams, TaskPromptRunResult } from '@memberjunction/task-graph';
import { PickUsageMetric, SumUsageTokenPair } from './taskGraphUsageMetrics.js';

/** The older name a workflow prompt reads the payload by (plan §5.7); `payload` is the documented one. */
const CURRENT_PAYLOAD_PLACEHOLDER = '_CURRENT_PAYLOAD';

function extractPromptUsage(result: AIPromptRunResult | null | undefined): { CostUsd?: number; TokensUsed?: number } {
    const promptRun = result?.promptRun;
    const chatUsage = result?.chatResult?.data?.usage;
    const costUsd = PickUsageMetric([
        promptRun?.TotalCost,
        promptRun?.Cost,
        result?.combinedCost,
        result?.cost,
        chatUsage?.cost,
    ]);
    const tokensUsed = PickUsageMetric([
        promptRun?.TokensUsedRollup,
        promptRun?.TokensUsed,
        SumUsageTokenPair(promptRun?.TokensPromptRollup, promptRun?.TokensCompletionRollup),
        SumUsageTokenPair(promptRun?.TokensPrompt, promptRun?.TokensCompletion),
        result?.combinedTokensUsed,
        result?.tokensUsed,
        SumUsageTokenPair(result?.combinedPromptTokens, result?.combinedCompletionTokens),
        SumUsageTokenPair(result?.promptTokens, result?.completionTokens),
        chatUsage?.totalTokens,
        SumUsageTokenPair(chatUsage?.promptTokens, chatUsage?.completionTokens),
    ]);
    return {
        ...(costUsd !== undefined ? { CostUsd: costUsd } : {}),
        ...(tokensUsed !== undefined ? { TokensUsed: tokensUsed } : {}),
    };
}

export class TaskGraphPromptRunner implements TaskPromptRunner {
    public async RunPromptForTask(params: TaskPromptRunParams): Promise<TaskPromptRunResult> {
        try {
            await AIEngine.Instance.Config(false, params.ContextUser);
            const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, params.PromptID));
            if (!prompt) {
                return { Success: false, ErrorMessage: `Prompt ${params.PromptID} is not in the engine's metadata.` };
            }

            const promptParams = new AIPromptParams();
            promptParams.prompt = prompt;
            promptParams.contextUser = params.ContextUser;
            promptParams.data = this.buildData(params);

            const result = await new AIPromptRunner().ExecutePrompt(promptParams);
            const usage = extractPromptUsage(result);
            if (!result?.success) {
                return {
                    Success: false,
                    ErrorMessage: result?.errorMessage ?? 'The prompt did not return a result.',
                    PromptRunID: result?.promptRun?.ID,
                    ...usage,
                };
            }

            const parsed = this.parseResponse(result.result);
            return {
                Success: true,
                Output: parsed.payload,
                PromptRunID: result.promptRun?.ID,
                ChatMessage: parsed.chatMessage,
                ...usage,
            };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[TaskGraphPromptRunner] Task ${params.TaskID} failed: ${message}`);
            return { Success: false, ErrorMessage: message };
        }
    }

    /**
     * What the prompt's template can see.
     *
     * The payload arrives as `payload`, and under the older name `_CURRENT_PAYLOAD`, rather than being
     * spread across the top level, so a payload key can never collide with a template parameter and
     * silently win. The in-run Flow executor (`FlowAgentType.InjectPayload`) provides the same two
     * names, so a template reads its data the same way however the flow was started.
     *
     * `flowContext` carries what the step knows about its own position: what its prerequisites
     * produced. Without it a prompt is reasoning about the payload alone and cannot refer to the step
     * immediately before it.
     *
     * **Every structured value goes through `ToPromptTemplateValue`**: a template can read it by field,
     * and it prints as JSON when written whole. Both halves have failed silently here before. In each
     * case the prompt run succeeds and the response is well-formed, but it is about nothing:
     * - Handed a plain object, `{{ _CURRENT_PAYLOAD }}` rendered "[object Object]". That kept the
     *   Content Pipeline reviewer rejecting a draft it could not read, on every iteration, forever.
     * - Handed JSON text, `{{ _CURRENT_PAYLOAD.assessment }}` rendered empty, because a string has no
     *   `.assessment`, and `| dump` encoded the JSON a second time.
     */
    private buildData(params: TaskPromptRunParams): Record<string, unknown> {
        const payload = params.InputPayload && typeof params.InputPayload === 'object'
            ? params.InputPayload as Record<string, unknown>
            : {};

        const dependencyOutputs: Record<string, unknown> = {};
        for (const [taskID, output] of params.DependencyOutputs) dependencyOutputs[taskID] = output;

        // One value under both names, so the run record can tell they are the same payload.
        const templatePayload = ToPromptTemplateValue(payload);
        return {
            payload: templatePayload,
            // A template parameter named `payload` is the author's explicit choice, so it wins.
            ...this.templateParameters(params.TemplateParameters),
            [CURRENT_PAYLOAD_PLACEHOLDER]: templatePayload,
            flowContext: ToPromptTemplateValue({ dependencyOutputs }),
        };
    }

    /**
     * The node's template parameters, with structured values prepared like the payload. A loop body's
     * item is usually an object: this is what makes both `{{ item.name }}` and `{{ item }}` render.
     */
    private templateParameters(parameters: TaskPromptRunParams['TemplateParameters']): Record<string, unknown> {
        const prepared: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(parameters ?? {})) {
            prepared[name] = ToPromptTemplateValue(value);
        }
        return prepared;
    }

    /**
     * Reads the model's response as a payload update, and notices when it wants to stop.
     *
     * **A prompt is the only node kind that can end the workflow early**, because it is the only one
     * doing open-ended reasoning: it can conclude the remaining steps are unnecessary. That is
     * expressed as a Chat-shaped response, and the dispatcher honours it by skipping what remains and
     * settling the parent Complete — rather than treating an early finish as an abandoned graph.
     *
     * Non-JSON is not an error. A prompt that answers in prose has still answered; it simply carries
     * no structured update, so it becomes a message rather than a payload merge.
     */
    private parseResponse(raw: unknown): { payload?: Record<string, unknown>; chatMessage?: string } {
        if (raw == null) return {};

        if (typeof raw === 'object') {
            return this.interpret(raw as Record<string, unknown>);
        }

        if (typeof raw === 'string') {
            const text = raw.trim();
            const fenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
            try {
                const parsed: unknown = JSON.parse(fenced);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return this.interpret(parsed as Record<string, unknown>);
                }
            } catch {
                // Prose, not JSON — see above.
            }
            return { chatMessage: text };
        }

        return {};
    }

    /** Separates "here is an update" from "we are done, tell them this". */
    private interpret(obj: Record<string, unknown>): { payload?: Record<string, unknown>; chatMessage?: string } {
        const nextStep = obj['nextStep'] as { type?: string } | undefined;
        const wantsChat = nextStep?.type === 'Chat' || obj['taskComplete'] === true;
        const message = typeof obj['message'] === 'string' ? obj['message'] : undefined;

        if (wantsChat && message) {
            // The payload still merges: a prompt that both concluded and produced data should not
            // lose the data because it also had something to say.
            return { payload: obj, chatMessage: message };
        }
        return { payload: obj };
    }
}
