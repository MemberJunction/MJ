/**
 * @fileoverview The prompt helper the Predictive Studio planning agents name in their `helperPlugins` (D6-T14b-9).
 *
 * An agent runs its own prompt as the child of the agent type's system prompt, and the prompt runner reads
 * `TimeoutMS` from the prompt it runs — the parent — so a child prompt's `TimeoutMS` never bounds the model call.
 * This helper copies the child prompt's bound onto `AIPromptParams.timeoutMS`, which the runner reads first: a Gemini
 * call that never answers is aborted with a retriable `AIPromptTimeoutError` instead of holding the session for minutes.
 */
import { RegisterClass } from '@memberjunction/global';
import { AgentPromptHelper, BaseAgentPromptHelper, type AgentRunContext } from '@memberjunction/ai-agents';
import type { AgentConfiguration, AIPromptParams, ExecuteAgentParams, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';

/** The `driverClass` the PS planning agents name for the `prompt` helper seam. */
export const PS_PROMPT_HELPER = 'PredictiveStudioPromptHelper';

@RegisterClass(BaseAgentPromptHelper, PS_PROMPT_HELPER)
export class PredictiveStudioPromptHelper extends AgentPromptHelper {
  public override async PreparePromptParams<P>(ctx: AgentRunContext, config: AgentConfiguration, payload: P, params: ExecuteAgentParams): Promise<AIPromptParams> {
    const promptParams = await super.PreparePromptParams(ctx, config, payload, params);
    return PredictiveStudioPromptHelper.ApplyChildPromptBound(promptParams, config.childPrompt);
  }

  /** Sets `timeoutMS` from the child prompt's `TimeoutMS` unless the caller set its own bound. */
  public static ApplyChildPromptBound(promptParams: AIPromptParams, childPrompt: Pick<MJAIPromptEntityExtended, 'TimeoutMS'> | undefined): AIPromptParams {
    const bound = childPrompt?.TimeoutMS;
    if (promptParams.timeoutMS === undefined && typeof bound === 'number' && bound > 0) promptParams.timeoutMS = bound;
    return promptParams;
  }
}
