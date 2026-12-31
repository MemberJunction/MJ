import { describe, it, expect, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import { AITestHarnessComponent } from './ai-test-harness.component';

/**
 * What the run dialog sends when it starts an agent. The rest of the component needs the AI runtime,
 * so this drives the send path on a bare instance, with the GraphQL client replaced.
 */
function harness(agentType: 'Flow' | 'Loop', fields: Record<string, unknown> = {}) {
    const runAIAgent = vi.fn(async (_request: { payload?: unknown; data?: unknown }) => ({ success: false }));
    const h = Object.create(AITestHarnessComponent.prototype) as AITestHarnessComponent;
    const provider = { GetEntityObject: async () => ({}), AI: { RunAIAgent: runAIAgent } };
    Object.defineProperty(h, 'ProviderToUse', { value: provider });
    Object.assign(h, {
        entity: { ID: 'agent-1', Type: agentType, EntityInfo: { Name: 'MJ: AI Agents' } },
        Mode: 'agent',
        ActiveTab: 'executionMonitor',
        ConversationMessages: [],
        AgentVariables: [],
        TemplateVariables: [],
        subAgentHistory: [],
        CurrentUserMessage: 'Hello',
        WorkflowStartingPayload: '',
        cdr: { markForCheck: () => undefined, detectChanges: () => undefined } as unknown as ChangeDetectorRef,
        ...fields,
    });
    return { h, sent: () => runAIAgent.mock.calls.map(([request]) => ({ payload: request.payload, data: request.data })) };
}

describe('AITestHarnessComponent starting a workflow', () => {
    it("sends the starting payload as the run's payload, and still as its data", async () => {
        const { h, sent } = harness('Flow', { WorkflowStartingPayload: '{ "ticker": "NVDA" }' });

        await h.RunWorkflow();

        expect(sent()).toEqual([{ payload: { ticker: 'NVDA' }, data: { ticker: 'NVDA' } }]);
    });

    it('sends an empty payload when the box is empty, so a second run does not inherit the first one\'s', async () => {
        const { h, sent } = harness('Flow', { lastAgentRunId: 'previous-run' });

        await h.RunWorkflow();

        expect(sent()[0].payload).toEqual({});
    });

    it('sends no payload for an agent someone is talking to', async () => {
        const { h, sent } = harness('Loop');

        await h.SendMessage();

        expect(sent()[0].payload).toBeUndefined();
    });
});
