/**
 * @fileoverview Finds the `MJ: AI Agent Relationships` row that governs a parent–sub-agent pair, so
 * every place that reads a row's settings (message mode, chat handling, the Consult advertising in
 * the prompt) agrees on which row that is.
 *
 * @module @memberjunction/ai-agents
 */
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity, MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';
import { IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ResolveProviderScopedAgentInheritanceChain } from './learning/CanonProviderAgentCascade';

/** Minimal catalog slice needed for provider-scoped relationship lookups (Astra R13-H5). */
export interface AgentRelationshipCatalog {
    readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
    readonly AgentRelationships?: ReadonlyArray<MJAIAgentRelationshipEntity>;
    GetAgentInheritanceChain?(agentId: string): ReadonlyArray<MJAIAgentEntity>;
}

/**
 * The parent's `BaseAgentID` inheritance chain as IDs, the parent itself first. An agent the engine
 * hasn't loaded has no chain, so it is just the parent.
 */
function GetParentChainIDs(parentAgentId: string, catalog?: AgentRelationshipCatalog): string[] {
    const engine = catalog ?? AIEngine.Instance;
    const chain =
        typeof engine.GetAgentInheritanceChain === 'function'
            ? engine.GetAgentInheritanceChain(parentAgentId)
            : catalog?.Agents
              ? ResolveProviderScopedAgentInheritanceChain(parentAgentId, catalog.Agents)
              : [];
    return chain.length > 0 ? chain.map((a) => a.ID).reverse() : [parentAgentId];
}

/**
 * The active relationship row for the pair, or undefined when there is none. Rows whose `Status`
 * isn't `Active` never count. When the parent has no row of its own, the rows of the agents it
 * inherits from are checked, nearest first, the same order sub-agent name resolution uses.
 */
export function FindActiveAgentRelationship(
    parentAgentId: string,
    subAgentId: string,
    catalog?: AgentRelationshipCatalog
): MJAIAgentRelationshipEntity | undefined {
    const relationships = catalog ? (catalog.AgentRelationships ?? []) : (AIEngine.Instance.AgentRelationships ?? []);
    const candidates = relationships.filter(
        (r) => r.Status === 'Active' && UUIDsEqual(r.SubAgentID, subAgentId)
    );
    if (candidates.length === 0) {
        return undefined;
    }
    const rowsByParent = IndexByUUID(candidates, (r) => r.AgentID);
    for (const agentId of GetParentChainIDs(parentAgentId, catalog)) {
        const row = rowsByParent.Get(agentId);
        if (row) {
            return row;
        }
    }
    return undefined;
}

/**
 * The relationship row whose `ChatHandlingOption` applies when this sub-agent returns a `Chat` step,
 * however it was dispatched (a relationship row, a runtime grant, a Flow step, a driver's override).
 *
 * A child of the parent, or of an agent the parent inherits from, is always dispatched as a child,
 * so no row applies to it and the parent's own option is used.
 */
export function FindChatHandlingRelationship(
    parentAgent: MJAIAgentEntityExtended,
    subAgent: MJAIAgentEntityExtended,
    catalog?: AgentRelationshipCatalog
): MJAIAgentRelationshipEntity | undefined {
    const parentID = subAgent.ParentID;
    if (parentID != null && new UUIDSet(GetParentChainIDs(parentAgent.ID, catalog)).Has(parentID)) {
        return undefined;
    }
    return FindActiveAgentRelationship(parentAgent.ID, subAgent.ID, catalog);
}
