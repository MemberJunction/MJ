/**
 * PB7–PB9 run shipped agents on a TestLLM script. Decision discovery, which MJ ships ON for Sage, makes a
 * model call the script was not written for, so the scripted runs turn it off per run while keeping every
 * other setting the agent declares.
 */
import { describe, it, expect } from 'vitest';
import { IsDecisionDiscoveryOn } from '@memberjunction/ai-agents';
import { DeterministicBenchmarkPromptParams } from '../checks/deterministic-agent-run-data';

/** Sage's shipped AgentTypePromptParams (metadata/agents/.sage-agent.json). */
const SAGE_PARAMS = JSON.stringify({
    includeForEachDocs: false,
    includeWhileDocs: false,
    includeVariableRefsDocs: false,
    includeScratchpadDocs: true,
    includeMessageExpansionDocs: false,
    enableTaskGraphs: true,
    enableHandoff: true,
    decisionsEnabled: true,
    decisionDiscovery: true,
});

describe('DeterministicBenchmarkPromptParams', () => {
    it('turns decisions and decision discovery off for an agent that ships with them on', () => {
        expect(IsDecisionDiscoveryOn(JSON.parse(SAGE_PARAMS) as Record<string, unknown>)).toBe(true);
        const params = DeterministicBenchmarkPromptParams(SAGE_PARAMS);
        expect(IsDecisionDiscoveryOn(params)).toBe(false);
        expect(params.decisionsEnabled).toBe(false);
    });

    it("keeps every other setting the agent declares, since some readers take the override instead of the agent's params", () => {
        const { decisionDiscovery: _off, decisionsEnabled: _disabled, ...rest } = DeterministicBenchmarkPromptParams(SAGE_PARAMS);
        const { decisionDiscovery: _on, decisionsEnabled: _enabled, ...declared } = JSON.parse(SAGE_PARAMS) as Record<string, unknown>;
        expect(rest).toEqual(declared);
    });

    it('works for an agent with no params', () => {
        expect(DeterministicBenchmarkPromptParams(null)).toEqual({ decisionsEnabled: false, decisionDiscovery: false });
    });

    it('refuses params that are not a JSON object', () => {
        expect(() => DeterministicBenchmarkPromptParams('[1,2]')).toThrow(/not a JSON object/);
    });
});
