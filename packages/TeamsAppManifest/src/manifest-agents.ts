/**
 * @module @memberjunction/teams-app-manifest
 * @description Chooses the agents that get a command in an All Agents or multi-agent Teams app menu.
 */

import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

/** The agent fields that the manifest and the app's agent rule need. */
export type TeamsManifestAgentRow = Pick<
    MJAIAgentEntity,
    'ID' | 'Name' | 'Description' | 'InvocationMode' | 'ParentID' | 'InstantiationMode'
>;

/**
 * The agents that get a command: directly discoverable agents, narrowed by `AllowedAgentIDs` when
 * set, less the excluded names (compared without case). Keeps the input order.
 * @throws Error when an excluded name matches none of these agents.
 */
export function SelectManifestAgents<T extends TeamsManifestAgentRow>(
    activeAgents: T[],
    allowedAgentIds: string[] | undefined,
    excludeNames: string[],
): T[] {
    const allowed = allowedAgentIds === undefined ? null : new UUIDSet(allowedAgentIds);
    const runnable = activeAgents.filter(
        (agent) => AIAgentPermissionHelper.IsDirectlyDiscoverable(agent) && (allowed === null || allowed.Has(agent.ID)),
    );
    const excluded = new Set(excludeNames.map(normalizeName));
    const runnableNames = new Set(runnable.map((agent) => normalizeName(agent.Name ?? '')));
    const unknown = excludeNames.filter((name) => !runnableNames.has(normalizeName(name)));
    if (unknown.length > 0) {
        throw new Error(
            `--exclude-agent names no agent that the Teams app can run: ${unknown.map((name) => `"${name.trim()}"`).join(', ')}.`,
        );
    }
    return runnable.filter((agent) => !excluded.has(normalizeName(agent.Name ?? '')));
}

function normalizeName(name: string): string {
    return name.trim().toLowerCase();
}
