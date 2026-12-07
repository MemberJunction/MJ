/**
 * The per-run agent-type prompt params a deterministic, scripted (TestLLM) agent benchmark runs with.
 *
 * A scripted run hands each chat call the next reply in its script, so the run is deterministic only
 * when every model call it makes is one the script was written for. Decision discovery is not: when an
 * agent's `AgentTypePromptParams` turn on `decisionsEnabled` and `decisionDiscovery` (MJ ships Sage that
 * way), every opening turn starts an `Agent discovery` decision call beside the first prompt, under a
 * 1,500 ms bound. That call reaches the same registered TestLLM, so it either takes a scripted reply
 * meant for a turn (the turns then run one reply short and end on the fallback) or times out and adds
 * a failed Decision step; in both cases the step tree, the payload pointer dedup and the stored bytes
 * no longer match what the benchmark measures.
 */

/**
 * The agent's own prompt params with decisions (the `decisionsEnabled` master switch, and with it
 * discovery) turned off, for `data.__agentTypePromptParams`.
 *
 * The agent's params are copied whole, not replaced by `{ decisionDiscovery: false }` alone, because
 * two readers of the override (`BaseAgent`'s action trust levels and the step dispatcher's result
 * compression) take it INSTEAD of the agent's params rather than merging it; a one-key override would
 * silently drop every other setting the agent declares.
 *
 * @param agentTypePromptParamsJson - The agent's `AgentTypePromptParams` column (JSON text, or null).
 */
export function DeterministicBenchmarkPromptParams(agentTypePromptParamsJson: string | null): Record<string, unknown> {
    return { ...parseParams(agentTypePromptParamsJson), decisionsEnabled: false, decisionDiscovery: false };
}

function parseParams(json: string | null): Record<string, unknown> {
    if (!json) {
        return {};
    }
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`AgentTypePromptParams is not a JSON object: ${json.slice(0, 120)}`);
    }
    return parsed as Record<string, unknown>;
}
