/**
 * @fileoverview Persists a workflow's graph as a Flow agent, via `AgentSpecSync`.
 *
 * This is the host side of the seam `WorkflowSpecSync` declares. It lives here, in the agent-manager,
 * because `AgentSpecSync` is the **one place that writes an agent** — it already owns atomic
 * multi-entity writes and the mutation audit, and a second writer would be a second set of rules
 * about what a valid agent record is.
 *
 * The conversion itself is `ConvertTaskGraphToAgentSpec`, shipped in Phase 4. That it is reusable
 * here without modification is the practical payoff of the convergence: "save a runtime graph as a
 * workflow" and "persist a workflow's graph" turn out to be the same operation, because after Phase 4
 * they are the same model.
 *
 * @module @memberjunction/ai-agent-manager
 */
import { RunView, UserInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ConvertTaskGraphToAgentSpec,
    type SaveAsWorkflowLoss,
    type WorkflowSpec,
} from '@memberjunction/ai-core-plus';
import { AgentSpecSync } from './agent-spec-sync';

/** ClassFactory key under which hosts resolve the writer. */
export const WORKFLOW_AGENT_WRITER_KEY = 'WorkflowAgentWriter';

// Use the shipped primary key so another user's same-named agent can never become the base.
export const FLOW_WORKFLOW_BASE_TEMPLATE_ID = '94BC04D2-9A3D-4461-AD8D-7D4030520EFE';

export type WorkflowAgentWriteResult = {
    AgentID?: string;
    Losses: SaveAsWorkflowLoss[];
    ErrorMessage?: string;
};

/** Base so hosts can resolve an implementation without importing this package directly. */
export abstract class WorkflowAgentWriterBase {
    public abstract PersistFlowAgent(
        spec: WorkflowSpec,
        context: { ContextUser: UserInfo; Provider: IMetadataProvider },
    ): Promise<WorkflowAgentWriteResult | string>;
}

@RegisterClass(WorkflowAgentWriterBase, WORKFLOW_AGENT_WRITER_KEY)
export class WorkflowAgentWriter extends WorkflowAgentWriterBase {
    /**
     * Converts the workflow's graph to a Flow `AgentSpec` and persists it.
     *
     * Returns all conversion losses even when no node could be converted.
     */
    public async PersistFlowAgent(
        spec: WorkflowSpec,
        context: { ContextUser: UserInfo; Provider: IMetadataProvider },
    ): Promise<WorkflowAgentWriteResult> {
        const flowTypeID = await this.resolveFlowAgentTypeID(context);
        const { Agents, Actions, Prompts } = await this.buildNameIndexes(context);
        const byName = (index: Map<string, string>, name: string): string | null => index.get(name.trim().toLowerCase()) ?? null;

        let counter = 0;
        const result = ConvertTaskGraphToAgentSpec(spec.graph, {
            // Deterministic within one call, and unique because AgentSpecSync assigns real keys on
            // insert — these only have to correlate steps to paths inside this payload.
            AgentID: `workflow-${Date.now()}-${counter}`,
            NextID: () => `wf-node-${++counter}`,
            ResolveAgentID: (name) => byName(Agents, name),
            // Without these, a saved Action step carries no action and a Decision step loses its
            // named prompt: the spec addresses both by name, and a step stores the ID.
            ResolveActionID: (name) => byName(Actions, name),
            ResolvePromptID: (name) => byName(Prompts, name),
            AllowEmptyDraft: spec.status === 'Draft',
            FlowAgentTypeID: flowTypeID,
            Name: spec.name,
        });

        if (!result.Success || !result.Spec) {
            return { Losses: result.Losses, ErrorMessage: result.ErrorMessage ?? 'The workflow could not be converted.' };
        }

        result.Spec.BaseAgentID = FLOW_WORKFLOW_BASE_TEMPLATE_ID;
        result.Spec.Description = spec.description ?? result.Spec.Description;
        result.Spec.Isolation = spec.isolation ?? spec.graph.isolation ?? result.Spec.Isolation;
        // A Draft or Paused workflow persists as a Disabled agent, so nothing can invoke it before
        // its author has turned it on — the schedule side makes the same choice for the same reason.
        // 'Disabled' and not 'Inactive': the latter is not a value `AIAgent.Status` accepts, so this
        // line used to make every non-Active save fail its CHECK constraint.
        result.Spec.Status = spec.status === 'Active' ? 'Active' : 'Disabled';

        const sync = AgentSpecSync.FromRawSpec(result.Spec, context.ContextUser, context.Provider);
        const saved = await sync.SaveToDatabaseOrThrow({ RequireTransaction: true });
        return { AgentID: saved.agentId, Losses: result.Losses };
    }

    /** Resolves the Flow agent type, so the persisted agent is a Flow rather than a Loop. */
    private async resolveFlowAgentTypeID(context: { ContextUser: UserInfo; Provider: IMetadataProvider }): Promise<string> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<{ ID: string }>(
            { EntityName: 'MJ: AI Agent Types', ExtraFilter: `Name='Flow'`, Fields: ['ID'], ResultType: 'simple' },
            context.ContextUser,
        );
        if (!result.Success) throw new Error(`Could not resolve Flow type: ${result.ErrorMessage}`);
        const id = result.Results?.[0]?.ID;
        if (!id) throw new Error("The 'Flow' agent type was not found — has the metadata seed been pushed?");
        return id;
    }

    /**
     * Name (and ID) → ID for every agent, action and prompt, in one batch, lowercased so a spec's
     * human-entered name or projected ID fallback still resolves.
     *
     * A failed load throws rather than leaving an index empty: an empty index resolves nothing, and
     * every agent, action and prompt in the workflow would then be reported lost — or, for an action,
     * saved pointing at nothing.
     */
    private async buildNameIndexes(
        context: { ContextUser: UserInfo; Provider: IMetadataProvider },
    ): Promise<{ Agents: Map<string, string>; Actions: Map<string, string>; Prompts: Map<string, string> }> {
        const entityNames = ['MJ: AI Agents', 'MJ: Actions', 'MJ: AI Prompts'];
        const results = await RunView.FromMetadataProvider(context.Provider).RunViews<{ ID: string; Name: string }>(
            entityNames.map((EntityName) => ({
                EntityName,
                Fields: ['ID', 'Name'],
                ResultType: 'simple' as const,
            })),
            context.ContextUser,
        );
        const failed = entityNames.filter((_, i) => !results[i]?.Success);
        if (failed.length > 0) {
            const reasons = failed.map((name) => `${name}: ${results[entityNames.indexOf(name)]?.ErrorMessage || 'no result'}`);
            throw new Error(`Could not load the names a workflow's steps refer to (${reasons.join('; ')}).`);
        }
        const [agents, actions, prompts] = results;
        const index = (rows: Array<{ ID: string; Name: string }>): Map<string, string> => {
            const map = new Map<string, string>();
            for (const r of rows) {
                if (r.Name?.trim()) map.set(r.Name.trim().toLowerCase(), r.ID);
                if (r.ID?.trim()) map.set(r.ID.trim().toLowerCase(), r.ID);
            }
            return map;
        };
        return { Agents: index(agents.Results), Actions: index(actions.Results), Prompts: index(prompts.Results) };
    }
}

/** Prevents tree-shaking of the registered writer. */
export function LoadWorkflowAgentWriter(): void {
    void WorkflowAgentWriter;
}
