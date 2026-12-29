/**
 * @module @memberjunction/teams-app-manifest
 * @description Chat commands for agents. The Teams command menu lists one command per agent.
 */

/**
 * The chat command for an agent: its name in lower case, with each run of other characters changed
 * to one hyphen. "Query Builder" gives "query-builder". Empty for a name with no letter or digit.
 */
export function AgentCommandName(agentName: string): string {
    const dashed = agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let start = 0;
    let end = dashed.length;
    while (start < end && dashed.charCodeAt(start) === 45) start++;
    while (end > start && dashed.charCodeAt(end - 1) === 45) end--;
    return dashed.slice(start, end);
}
