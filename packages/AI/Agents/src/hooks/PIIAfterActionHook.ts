import type { AgentConfiguration, AIPromptParams, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { PIIEgressInterceptor } from '@memberjunction/ai-prompts';
import { GenerateVaultID } from '@memberjunction/pii-protection';
import { AgentPromptPIIScope } from '../helpers/AgentPIIScope.js';
import { BaseAgentMiddlewareHook, type AgentAfterActionHookContext } from './BaseAgentMiddlewareHook.js';

/** Scrub only the values returned to the agent. The caller's original input bindings remain intact. */
export class PIIAfterActionHook extends BaseAgentMiddlewareHook {
    public readonly Name = 'PIIAfterActionHook';
    public override readonly Priority = 20;
    private readonly runScopes = new WeakMap<AgentAfterActionHookContext['Params'], string>();

    public constructor(private readonly policy?: AIPromptParams['piiPolicy'],
        private readonly runID?: string, private readonly tainted = false, private readonly config?: AgentConfiguration) {
        super();
    }

    public override async AfterAction(context: AgentAfterActionHookContext): Promise<void> {
        const { ActionEntity, Params, Result } = context;
        const policy = this.policy ?? context.Metadata.piiPolicy ?? Params.piiPolicy;
        if (policy === 'Off' || (typeof policy === 'object' && policy.Mode === 'Off')) return;
        try {
            const scope = AgentPromptPIIScope(Params, this.runID, this.config);
            if (!policy && !scope.agent?.RedactionModeID && !Params.configurationId) return;
            const interceptor = await PIIEgressInterceptor.Create({
                ...scope, piiPolicy: policy, configurationId: Params.configurationId,
                contextUser: context.ContextUser ?? Params.contextUser, provider: context.Provider ?? Params.provider,
                conversationId: scope.conversationId ?? this.runScope(Params),
                cancellationToken: Params.cancellationToken
            });
            if (!interceptor) return;
            if ((this.tainted || Params.SecurityEnvelope?.IsRunTainted) && ActionEntity.Config_Object?.disallowWhenTainted) {
                this.withhold(context);
                return;
            }
            // An explicitly authorized restore action would otherwise undo itself immediately.
            if (ActionEntity.Name?.trim().toLowerCase() === 'rehydrate redacted text') return;
            const outputs = Result.Params?.filter(param => param.Type !== 'Input') ?? [];
            const batch = await interceptor.ScrubStructured({ Message: Result.Message, Outputs: outputs.map(param => param.Value) });
            if (interceptor.BlockOnDetect && batch.RedactionCount > 0) {
                this.withhold(context);
                return;
            }
            Result.Message = batch.ScrubbedData.Message;
            let index = 0;
            if (Result.Params) {
                Result.Params = Result.Params.map(param => param.Type === 'Input' ? param :
                    { ...param, Value: batch.ScrubbedData.Outputs[index++] });
            }
        } catch {
            // The registry logs and continues after a thrown hook. Remove the payload here on failure.
            this.withhold(context);
        }
    }

    private runScope(params: AgentAfterActionHookContext['Params']): string {
        const id = this.runScopes.get(params) ?? GenerateVaultID();
        this.runScopes.set(params, id);
        return id;
    }

    private withhold(context: AgentAfterActionHookContext): void {
        context.Result.Success = false;
        context.Result.Message = 'PII_EGRESS_BLOCKED';
        context.Result.Params = [];
    }
}

/** Carry the same reversible scope across the action and the next model turn. */
export function ApplyAgentPIIPolicy(prompt: AIPromptParams, params: ExecuteAgentParams, runID?: string,
    config?: AgentConfiguration): void {
    Object.assign(prompt, AgentPromptPIIScope(params, runID, config));
}
