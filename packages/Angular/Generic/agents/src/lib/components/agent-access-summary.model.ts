/**
 * @fileoverview Pure, agent-level summaries of who an AI agent is open to, for permission UIs.
 *
 * The per-user decision lives in `AIAgentPermissionHelper.ComputeEffectivePermissionsSync`
 * (`@memberjunction/ai-engine-base`) and `ComputeDirectAIAgentPermissions`
 * (`@memberjunction/core-entities`). Those answer "can THIS user run it?". A permissions screen
 * has to answer a different question — "what does the absence or presence of permission rows mean
 * for everyone?" — so these functions restate the same rules at the agent level:
 *
 * | Permission rows on the agent           | Who can use it                                       |
 * | -------------------------------------- | ---------------------------------------------------- |
 * | None                                   | Owner only (root and derived agents alike)           |
 * | User / Role rows only                  | Owner + the users and roles those rows name          |
 * | An `Everyone` row                      | Every signed-in user, at that row's level            |
 *
 * Anonymous and guest sessions never match an `Everyone` row.
 *
 * On top of that, running a derived agent requires Run access on every ancestor in its
 * `BaseAgentID` chain (at most {@link MAX_AGENT_ANCESTOR_DEPTH} hops); a missing, cyclic or
 * over-deep chain refuses running outright.
 *
 * @module @memberjunction/ng-agents
 */
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** The most `BaseAgentID` hops the runtime walks before it refuses to run an agent. */
export const MAX_AGENT_ANCESTOR_DEPTH = 5;

/**
 * What an agent's own permission rows (or their absence) mean for users other than its owner.
 * - `public` — an `Everyone` row: every signed-in user can use it at that row's level.
 * - `owner-only` — no rows: private to its owner, whether root or derived.
 * - `acl` — User / Role rows only: the owner plus the users and roles those rows name.
 */
export type AgentDefaultAccessKind = 'public' | 'owner-only' | 'acl';

/** The `MJ: AI Agents` columns needed to place an agent in its inheritance chain. */
export interface AgentAccessNode {
    ID: string;
    Name: string | null;
    BaseAgentID: string | null;
}

/**
 * How an agent's ancestors limit who can run it.
 * - `none` — root agent, or an `Everyone` row on every ancestor lets all signed-in users run it.
 * - `restricted` — the named ancestors limit running to their own owners/grantees.
 * - `unverifiable` — an ancestor could not be read (hidden from the viewer, or not loaded).
 * - `too-deep` — the chain exceeds {@link MAX_AGENT_ANCESTOR_DEPTH}; nobody can run the agent.
 * - `cycle` — the chain loops; nobody can run the agent.
 * - `unknown` — the ancestors could not be loaded at all.
 */
export type AncestorRunGate =
    | { Kind: 'none' }
    | { Kind: 'restricted'; AncestorNames: string[] }
    | { Kind: 'unverifiable' }
    | { Kind: 'too-deep' }
    | { Kind: 'cycle' }
    | { Kind: 'unknown' };

/** True when the agent derives from a prototype (`BaseAgentID` is set and non-blank). */
export function IsDerivedAgent(agent: Pick<AgentAccessNode, 'BaseAgentID'>): boolean {
    return agent.BaseAgentID != null && String(agent.BaseAgentID).trim().length > 0;
}

/**
 * Classifies an agent's default access from its permission-row count and whether it carries an
 * `Everyone` grant. Zero permission rows always means `owner-only` for both root and derived
 * agents; an `Everyone` grant classifies as `public`.
 * @param _agent - The agent; its kind no longer changes the answer.
 * @param permissionRowCount - How many `MJ: AI Agent Permissions` rows name this agent.
 * @param hasEveryoneGrant - True when a `Type = 'Everyone'` row grants view or run access.
 */
export function ClassifyAgentDefaultAccess(
    _agent: Pick<AgentAccessNode, 'BaseAgentID'>,
    permissionRowCount: number,
    hasEveryoneGrant = false,
): AgentDefaultAccessKind {
    if (hasEveryoneGrant) {
        return 'public';
    }
    if (permissionRowCount > 0) {
        return 'acl';
    }
    return 'owner-only';
}

/**
 * Walks an agent's `BaseAgentID` chain the way the runtime does and reports which ancestors keep
 * some users from running it. An ancestor restricts running unless an `Everyone` row on it lets
 * every signed-in user run it.
 * @param agent - The agent whose ancestors are summarized.
 * @param ancestors - Ancestor rows visible to the viewer, in any order.
 * @param everyoneRunAgentIds - The IDs of the ancestors whose `Everyone` row grants Run (directly or
 *   through Edit / Delete).
 */
export function SummarizeAncestorRunGate(
    agent: AgentAccessNode,
    ancestors: readonly AgentAccessNode[],
    everyoneRunAgentIds: readonly string[],
): AncestorRunGate {
    const runnableByEveryone = new UUIDSet(everyoneRunAgentIds);
    const visited = new UUIDSet([agent.ID]);
    const restricting: string[] = [];
    let currentId: string | null = IsDerivedAgent(agent) ? agent.BaseAgentID : null;
    let depth = 0;
    while (currentId && depth < MAX_AGENT_ANCESTOR_DEPTH) {
        if (visited.Has(currentId)) {
            return { Kind: 'cycle' };
        }
        visited.Add(currentId);
        const ancestor = findNode(ancestors, currentId);
        if (!ancestor) {
            return { Kind: 'unverifiable' };
        }
        if (!runnableByEveryone.Has(ancestor.ID)) {
            restricting.push(ancestor.Name?.trim() || ancestor.ID);
        }
        currentId = IsDerivedAgent(ancestor) ? ancestor.BaseAgentID : null;
        depth++;
    }
    if (currentId) {
        return { Kind: 'too-deep' };
    }
    return restricting.length > 0 ? { Kind: 'restricted', AncestorNames: restricting } : { Kind: 'none' };
}

/**
 * Plain-language notice for a permissions screen describing how ancestors limit running, or
 * `null` when they do not.
 */
export function DescribeAncestorRunGate(gate: AncestorRunGate): string | null {
    switch (gate.Kind) {
        case 'none':
            return null;
        case 'restricted':
            return describeRestrictingAncestors(gate.AncestorNames);
        case 'unverifiable':
            return `Some of the agents this one is built on aren't visible to you, so who can run it can't be ` +
                `fully determined. Anyone who can't run every one of them can't run this agent.`;
        case 'too-deep':
            return `This agent is built on a chain of more than ${MAX_AGENT_ANCESTOR_DEPTH} agents, so no one can run it.`;
        case 'cycle':
            return `The chain of agents this one is built on loops back on itself, so no one can run it.`;
        case 'unknown':
            return `The permissions of the agents this one is built on couldn't be loaded, so who can run it ` +
                `may be narrower than shown here.`;
    }
}

function describeRestrictingAncestors(names: readonly string[]): string {
    if (names.length === 1) {
        return `Running also depends on the agent this one is built on: ${names[0]} restricts who can run it. ` +
            `A user — including this agent's owner — can run this agent only if they can also run ${names[0]}.`;
    }
    return `Running also depends on the agents this one is built on: ${names.join(', ')} ` +
        `restrict who can run them. A user — including this agent's owner — can run this agent only ` +
        `if they can also run each of those.`;
}

function findNode(nodes: readonly AgentAccessNode[], id: string): AgentAccessNode | undefined {
    return nodes.find((n) => UUIDsEqual(n.ID, id));
}
