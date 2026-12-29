import { BaseEntity, CompositeKey, LogErrorEx, IMetadataProvider } from "@memberjunction/core";
import { MJActionExecutionLogEntity, MJAIAgentRunStepEntity, MJAIPromptRunEntity } from "@memberjunction/core-entities";
import { RegisterClass, UUIDsEqual } from "@memberjunction/global";
import { MJAIAgentRunEntityExtended } from "./MJAIAgentRunEntityExtended";

/**
 * Read-only summary of a Prompt step's `MJ: AI Prompt Runs` record, excluding heavyweight
 * `Messages` and `Result` blobs. Never exposed as a complete saveable `BaseEntity`.
 *
 * The optional `*Rollup` columns allow read-only token/cost rollup callers (such as checkpoint
 * resume) to preserve prompt, completion, cache, and thinking breakdowns without fetching full
 * prompt-run blobs.
 */
export interface PromptRunSummary {
    readonly ID: MJAIPromptRunEntity['ID'];
    readonly TokensUsed: MJAIPromptRunEntity['TokensUsed'];
    readonly TotalCost: MJAIPromptRunEntity['TotalCost'];
    readonly TokensUsedRollup?: MJAIPromptRunEntity['TokensUsedRollup'];
    readonly TokensPromptRollup?: MJAIPromptRunEntity['TokensPromptRollup'];
    readonly TokensCompletionRollup?: MJAIPromptRunEntity['TokensCompletionRollup'];
    readonly TokensCacheReadRollup?: MJAIPromptRunEntity['TokensCacheReadRollup'];
    readonly TokensCacheWriteRollup?: MJAIPromptRunEntity['TokensCacheWriteRollup'];
    readonly TokensThinkingRollup?: MJAIPromptRunEntity['TokensThinkingRollup'];
}

@RegisterClass(BaseEntity, "MJ: AI Agent Run Steps")
export class MJAIAgentRunStepEntityExtended extends MJAIAgentRunStepEntity {
    private _actionExecutionLog?: MJActionExecutionLogEntity;
    /**
     * If StepType == 'Actions', this property can be used to stash the MJActionExecutionLogEntity
     * which contains the execution log of the action that was executed in this step.
     * This is useful for debugging and tracking the execution of actions within the agent run step.
     * 
     * NOTE: This property is only applicable when StepType is 'Actions'.
     * 
     */
    public get ActionExecutionLog(): MJActionExecutionLogEntity | undefined {
        return this._actionExecutionLog;
    }
    public set ActionExecutionLog(value: MJActionExecutionLogEntity | undefined) {
        this._actionExecutionLog = value;
    }

    private _subAgentRun?: MJAIAgentRunEntityExtended;
    /**
     * If StepType == 'Sub-Agent', this property can be used to stash the MJAIAgentRunEntityExtended
     * which contains the sub-agent run details.
     * This is useful for tracking the execution of sub-agents within the agent run step.
     * 
     * NOTE: This property is only applicable when StepType is 'Sub-Agent'.
     */
    public get SubAgentRun(): MJAIAgentRunEntityExtended | undefined {
        return this._subAgentRun;
    }
    public set SubAgentRun(value: MJAIAgentRunEntityExtended | undefined) {
        this._subAgentRun = value;
    }

    private _promptRun?: MJAIPromptRunEntity;
    /**
     * If StepType == 'Prompt', this property can be used to stash the MJAIPromptRunEntity
     * which contains the prompt run details.
     * This is useful for tracking the execution of prompts within the agent run step.
     * 
     * NOTE: This property is only applicable when StepType is 'Prompt'.
     */
    public get PromptRun(): MJAIPromptRunEntity | undefined {
        return this._promptRun;
    }
    public set PromptRun(value: MJAIPromptRunEntity | undefined) {
        this._promptRun = value;
    }

    private _promptRunSummary?: PromptRunSummary;
    /**
     * Lightweight, read-only summary metrics (`TokensUsed`, `TotalCost`, and optional `*Rollup`
     * breakdown columns) for a prompt-backed step, populated without fetching heavyweight
     * `Messages`/`Result` blobs.
     *
     * NOTE: This is intentionally a plain summary object, never a partially loaded saveable entity.
     */
    public get PromptRunSummary(): PromptRunSummary | undefined {
        return this._promptRunSummary;
    }
    public set PromptRunSummary(value: PromptRunSummary | undefined) {
        this._promptRunSummary = value;
    }

    /**
     * Explicitly loads the full `MJ: AI Prompt Runs` entity (including `Messages` and `Result` blobs)
     * for this step on demand when `StepType === 'Prompt'` and `TargetLogID` is set.
     *
     * Automatic loading during step hydration (`LoadFromData` / `InnerLoad`) is intentionally skipped
     * so opening conversations or loading agent run trees never triggers an N+1 full-blob fetch.
     */
    public async LoadPromptRun(): Promise<MJAIPromptRunEntity | undefined> {
        if (this.StepType !== 'Prompt' || !this.TargetLogID?.length) {
            return undefined;
        }
        if (this._promptRun && UUIDsEqual(this._promptRun.ID, this.TargetLogID)) {
            return this._promptRun;
        }
        const md = this.ProviderToUse as unknown as IMetadataProvider;
        // prompt-run-writer-ok: loads a step's run for whoever inspects the step, so that user's read filter applies
        const promptRun = await md.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', this.ContextCurrentUser);
        const loaded = await promptRun.Load(this.TargetLogID);
        if (!loaded) {
            this._promptRun = undefined;
            return undefined;
        }
        this._promptRun = promptRun;
        return this._promptRun;
    }

    /**
     * Override GetAll to include extended properties for serialization.
     * This enables streaming of the full object structure including related entities.
     */
    public override GetAll(): any {
        const baseData = super.GetAll();
        
        // Add related entities based on StepType with __ prefix
        const extended: any = { ...baseData };
        
        if (this.StepType === 'Prompt' && this._promptRun) {
            extended.__promptRun = this._promptRun.GetAll();
        } else if (this.StepType === 'Actions' && this._actionExecutionLog) {
            extended.__actionExecutionLog = this._actionExecutionLog.GetAll();
        } else if (this.StepType === 'Sub-Agent' && this._subAgentRun) {
            extended.__subAgentRun = this._subAgentRun.GetAll(); // Recursive!
        }
        
        return extended;
    }
    
    public override async LoadFromData(data: any, _replaceOldValues?: boolean): Promise<boolean> {
        // Extract our special properties before passing to super
        const { __promptRun, __actionExecutionLog, __subAgentRun, ...baseData } = data;
        
        // Load base properties
        const baseResult = await super.LoadFromData(baseData, _replaceOldValues);
        if (!baseResult) {
            return false;
        }
        
        // Handle extended properties based on StepType
        const md = this.ProviderToUse as unknown as IMetadataProvider;
        
        if (this.StepType === 'Prompt' && __promptRun) {
            // prompt-run-writer-ok: hydrates a step's run for whoever reads the step, so that user's read filter applies
            this._promptRun = await md.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', this.ContextCurrentUser);
            await this._promptRun.LoadFromData(__promptRun);
        } else if (this.StepType === 'Actions' && __actionExecutionLog) {
            this._actionExecutionLog = await md.GetEntityObject<MJActionExecutionLogEntity>('MJ: Action Execution Logs', this.ContextCurrentUser);
            await this._actionExecutionLog.LoadFromData(__actionExecutionLog);
        } else if (this.StepType === 'Sub-Agent' && __subAgentRun) {
            this._subAgentRun = await md.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', this.ContextCurrentUser);
            await this._subAgentRun.LoadFromData(__subAgentRun);
        } else if (this.ID?.length > 0 && this.StepType !== 'Prompt') {
            await this.LoadRelatedData();
        }
        
        return true;
    }

    public override async InnerLoad(CompositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad)) {
            return await this.LoadRelatedData();
        }
        else {
            return false;
        }
    }

    /**
     * Based on the step type, for an existing record, it will load the related records automatically
     */
    protected async LoadRelatedData(): Promise<boolean> {
        try {
            if (this.ID?.length > 0 && this.TargetLogID?.length > 0) {
                // only do this for existing records
                const md = this.ProviderToUse as unknown as IMetadataProvider;
                switch (this.StepType) {
                    case "Actions":
                        this._actionExecutionLog = await md.GetEntityObject<MJActionExecutionLogEntity>("MJ: Action Execution Logs", this.ContextCurrentUser);
                        await this._actionExecutionLog.Load(this.TargetLogID);
                        break;
                    case "Sub-Agent":
                        this._subAgentRun = await md.GetEntityObject<MJAIAgentRunEntityExtended>("MJ: AI Agent Runs", this.ContextCurrentUser);
                        await this._subAgentRun.Load(this.TargetLogID);
                        break;
                    case "Prompt":
                        // Do not auto-load full MJ: AI Prompt Runs records (which carry large Messages/Result blobs)
                        // during step hydration — opening conversations with many agent runs would trigger an N+1
                        // SingleMJAIPromptRun flood on MJAPI. Callers that need full prompt-run details call LoadPromptRun().
                        break;
                    default:
                        // no related data to load for other step types
                        break;
                }
            }
            return true;
        }
        catch (error) {
            LogErrorEx({
                error,
                message: `Error loading related data for AI Agent Run Step ID: ${this.ID}, Step Type: ${this.StepType}`,
            });
            return false;
        }
    }
} 
